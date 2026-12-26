import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { ATTACHMENT_STORAGE, AttachmentStorageService } from '../attachments/storage/attachment-storage.types';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { RequestActor, RequestCommunicationService, safeRequestFileSelect } from './request-communication.service';
import { parseCustomerRequestFormSchema } from './customer-request-form';
import { mayDownloadRequestFile } from './customer-request-communication.policy';

const mime: Record<string, string> = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.txt': 'text/plain', '.log': 'text/plain', '.csv': 'text/csv', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
export function validateRequestFile(name: string, buffer: Buffer, maxBytes: number, allowlist: string) {
  const extension = extname(name).toLowerCase();
  if (!mime[extension] || !allowlist.split(',').map(value => value.trim().toLowerCase()).includes(extension)) throw new BadRequestException('پسوند فایل مجاز نیست');
  if (!buffer?.length || buffer.length > maxBytes) throw new BadRequestException('فایل خالی یا بزرگ‌تر از حد مجاز است');
  const hex = buffer.subarray(0, 8).toString('hex');
  if (extension === '.pdf' && buffer.subarray(0, 5).toString() !== '%PDF-') throw new BadRequestException('محتوای PDF معتبر نیست');
  if (extension === '.png' && hex !== '89504e470d0a1a0a') throw new BadRequestException('محتوای PNG معتبر نیست');
  if (['.jpg', '.jpeg'].includes(extension) && !hex.startsWith('ffd8ff')) throw new BadRequestException('محتوای JPEG معتبر نیست');
  if (['.docx', '.xlsx'].includes(extension)) {
    // Conservative OOXML container checks, not malware scanning or full archive validation.
    const text = buffer.toString('latin1');
    if (!hex.startsWith('504b0304') || !text.includes('[Content_Types].xml') || !text.includes(extension === '.docx' ? 'word/' : 'xl/') || /vbaProject\.bin|\.exe/i.test(text)) throw new BadRequestException('ساختار فایل Office مجاز نیست');
  }
  if (['.txt', '.log', '.csv'].includes(extension) && (buffer.includes(0) || buffer.subarray(0, 2).toString() === 'MZ')) throw new BadRequestException('محتوای فایل متنی مجاز نیست');
  return mime[extension];
}

@Injectable()
export class RequestMessageFilesService {
  constructor(private readonly prisma: PrismaService, private readonly communication: RequestCommunicationService, private readonly config: ConfigService, private readonly audit: AuditLogService, @Inject(ATTACHMENT_STORAGE) private readonly storage: AttachmentStorageService) {}
  async upload(requestId: string, file: Express.Multer.File | undefined, actor: RequestActor, field?: string) {
    const request = await this.communication.access(requestId, actor);
    const formField = field && parseCustomerRequestFormSchema(request.request.formVersion?.schema).fields.find(f => f.key === field);
    if (field !== undefined && (!actor.portal || request.creatorMembershipId !== actor.portal.membershipId ||
      request.status !== 'DRAFT' || !formField || !['PDF', 'IMAGE'].includes(formField.type))) {
      throw new ForbiddenException('بارگذاری برای این فیلد مجاز نیست');
    }
    if (!formField && !this.communication.actions(request, actor).upload) throw new ForbiddenException('مجوز بارگذاری پیوست ندارید');
    if (!file) throw new BadRequestException('فایل الزامی است');
    const name = Array.from(file.originalname).map(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || /[\\/<>:"|?*\u202a-\u202e\u2066-\u2069]/.test(char) ? '_' : char).join('').slice(-180) || 'file.txt';
    const configuredSize = Number(this.config.get('REQUEST_ATTACHMENT_MAX_BYTES', 10485760));
    const maxBytes = Number.isFinite(configuredSize) && configuredSize > 0 ? Math.min(configuredSize, 26214400) : 10485760;
    const mimeType = validateRequestFile(name, file.buffer, maxBytes, this.config.get('REQUEST_ATTACHMENT_EXTENSIONS', '.pdf,.png,.jpg,.jpeg,.txt,.log,.csv,.docx,.xlsx'));
    if (formField && (formField.type === 'PDF' ? mimeType !== 'application/pdf' : !mimeType.startsWith('image/'))) {
      throw new BadRequestException('نوع فایل با فیلد سازگار نیست');
    }
    const authorId = actor.portal?.userId ?? actor.internal!.userId;
    const stored = await this.storage.save({ buffer: file.buffer, storedFileName: `${randomUUID()}${extname(name).toLowerCase()}`, relativeDirectory: `request-messages/${request.organizationId}/${requestId}`, mimeType });
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "customer_requests" WHERE "id"=${requestId} FOR UPDATE`;
        const latest = await tx.customerRequest.findUniqueOrThrow({ where: { id: requestId } });
        if (formField ? latest.status !== 'DRAFT' : !this.communication.actions(latest, actor).upload) throw new ConflictException('درخواست دیگر قابل ویرایش نیست');
        const active = await tx.customerRequestMessageFile.count({ where: { requestId, authorId, messageId: null, deletedAt: null, expiresAt: { gt: new Date() } } });
        if (active >= 10) throw new BadRequestException('حداکثر ۱۰ فایل موقت برای این درخواست مجاز است');
        return tx.customerRequestMessageFile.create({ data: { requestId, organizationId: request.organizationId, companyId: request.companyId, authorId, membershipId: actor.portal?.membershipId ?? null, principalType: formField ? 'FORM:' + formField.key : actor.portal ? 'CUSTOMER' : 'INTERNAL', name, mimeType, sizeBytes: file.buffer.length, objectKey: stored.objectKey, storagePath: stored.storagePath, bucket: stored.bucket, expiresAt: new Date(Date.now() + 86400000) }, select: safeRequestFileSelect });
      });
    } catch (error) { await this.storage.delete(stored.objectKey, stored.storagePath, stored.bucket); throw error; }
  }
  async download(requestId: string, fileId: string, actor: RequestActor) {
    const request = await this.communication.access(requestId, actor);
    const file = await this.prisma.customerRequestMessageFile.findFirst({ where: { id: fileId, requestId, organizationId: request.organizationId, companyId: request.companyId, deletedAt: null }, include: { message: { select: { visibility: true, requestId: true } } } });
    const formKey = file?.principalType.startsWith('FORM:') ? file.principalType.slice(5) : null;
    const saved = formKey && (request.request.answers as Record<string, unknown> | null)?.[formKey] === fileId;
    if (!file || (!saved && !mayDownloadRequestFile(requestId, Boolean(actor.portal), file.message))) throw new NotFoundException('پیوست یافت نشد');
    await this.audit.record({ actorId: actor.portal?.userId ?? actor.internal!.userId, organizationId: request.organizationId, entityType: 'customer-request-file', entityId: fileId, action: 'customer_request.attachment_downloaded', metadata: { requestId, companyId: request.companyId } });
    return { stream: await this.storage.getStream(file.objectKey, file.storagePath, file.bucket), name: file.name, sizeBytes: file.sizeBytes };
  }
  async remove(requestId: string, fileId: string, actor: RequestActor) {
    const request = await this.communication.access(requestId, actor);
    const removed = await this.prisma.customerRequestMessageFile.updateMany({ where: { id: fileId, requestId, organizationId: request.organizationId, companyId: request.companyId, authorId: actor.portal?.userId ?? actor.internal!.userId, membershipId: actor.portal?.membershipId ?? null, principalType: actor.portal ? 'CUSTOMER' : 'INTERNAL', messageId: null, deletedAt: null }, data: { deletedAt: new Date() } });
    if (!removed.count) throw new NotFoundException('فایل موقت متعلق به شما یافت نشد');
    return { success: true };
  }
  @Interval(300000)
  async cleanup() {
    const rows = await this.prisma.customerRequestMessageFile.findMany({ where: { messageId: null, OR: [{ expiresAt: { lt: new Date() } }, { deletedAt: { not: null } }] }, take: 50 });
    for (const file of rows) {
      // Atomically claim expiration before touching storage so posting cannot race deletion.
      const claimed = await this.prisma.customerRequestMessageFile.updateMany({ where: { id: file.id, messageId: null, OR: [{ expiresAt: { lt: new Date() } }, { deletedAt: { not: null } }] }, data: { deletedAt: new Date() } });
      if (!claimed.count) continue;
      try { await this.storage.delete(file.objectKey, file.storagePath, file.bucket); await this.prisma.customerRequestMessageFile.deleteMany({ where: { id: file.id, messageId: null, deletedAt: { not: null } } }); } catch { /* Retry cleanup without recording provider details. */ }
    }
  }
}
