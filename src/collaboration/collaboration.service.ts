import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { CollaborationChannelMemberRole, CollaborationChannelVisibility, CollaborationTopicCategory, ConversationEntityType, ConversationMessageType, FileAttachmentEntityType, Prisma } from '@prisma/client';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { getCurrentOrganizationId, tenantScope } from '../common/tenant/tenant-scope.util';
import { PrismaService } from '../prisma/prisma.service';
import { CollaborationAccessService } from './collaboration-access.service';
import { AddCollaborationChannelMemberDto, BulkAddCollaborationChannelMembersDto, CollaborationAttentionQueryDto, CreateCollaborationChannelDto, CreateCollaborationTopicDto, UpdateCollaborationChannelDto, UpdateCollaborationChannelMemberRoleDto, UpdateCollaborationTopicDto } from './dto/collaboration.dto';

type CollaborationLastMessage = {
  id: string;
  preview: string;
  createdAt: string;
  type: string;
  senderType: string;
  author: { id: string; fullName: string } | null;
};

type AccessibleCollaborationChannel = {
  id: string;
  name: string;
  description: string | null;
  visibility: CollaborationChannelVisibility;
  topicId: string;
  topic: { id: string; name: string; description: string | null; category: CollaborationTopicCategory };
};

type ActivityHourRow = {
  hourStart: string;
  messageCount: number;
  questionCount: number;
  unansweredCount: number;
};

@Injectable()
export class CollaborationService {
  constructor(private readonly prisma: PrismaService, private readonly access: CollaborationAccessService, private readonly audit: AuditLogService) {}

  async listTopics(user: CurrentUserPayload, category?: CollaborationTopicCategory) {
    this.requirePermission(user, 'collaboration:view');
    const organizationId = getCurrentOrganizationId(user);
    return this.prisma.withTenantTransaction(tenantScope.require(user), async (tx) => {
      const topics = await tx.collaborationTopic.findMany({
        where: { organizationId, archivedAt: null, ...(category ? { category } : {}), channels: { some: { archivedAt: null, OR: [{ visibility: 'PUBLIC' }, { members: { some: { userId: user.userId } } }] } } },
        include: { channels: { where: { archivedAt: null, OR: [{ visibility: 'PUBLIC' }, { members: { some: { userId: user.userId } } }] }, include: { members: { where: { userId: user.userId }, select: { role: true } }, _count: { select: { members: true } } }, orderBy: { createdAt: 'asc' } } },
        orderBy: { updatedAt: 'desc' },
      });
      const channelIds = topics.flatMap((topic) => topic.channels.map((channel) => channel.id));
      const [unread, latestMessages] = await Promise.all([
        this.unreadByChannel(tx, organizationId, user.userId, channelIds),
        this.latestChannelMessages(tx, organizationId, channelIds),
      ]);
      return { data: topics.map((topic) => ({ ...topic, channels: topic.channels.map((channel) => this.presentChannel(channel, unread.get(channel.id) ?? 0, latestMessages.get(channel.id) ?? null)), unreadCount: topic.channels.reduce((sum, channel) => sum + (unread.get(channel.id) ?? 0), 0) })), totalUnreadCount: [...unread.values()].reduce((sum, value) => sum + value, 0) };
    });
  }

  async createTopic(dto: CreateCollaborationTopicDto, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:topic:create');
    const organizationId = getCurrentOrganizationId(user);
    const name = dto.name.trim();
    try {
      const topic = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationTopic.create({
        data: { organizationId, name, description: dto.description?.trim() || null, category: dto.category, createdById: user.userId, channels: { create: { organizationId, name: 'عمومی', visibility: 'PUBLIC', createdById: user.userId, members: { create: { userId: user.userId, role: 'OWNER', addedById: user.userId } } } } },
        include: { channels: { include: { members: true } } },
      }));
      await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-topic', entityId: topic.id, action: 'collaboration.topic_created', after: topic });
      return topic;
    } catch (error) { this.rethrowUnique(error, 'موضوعی با این نام وجود دارد'); }
  }

  async getTopic(id: string, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:view');
    const result = await this.listTopics(user);
    const topic = result.data.find((item) => item.id === id);
    if (!topic) throw new NotFoundException('موضوع یافت نشد');
    return topic;
  }

  async updateTopic(id: string, dto: UpdateCollaborationTopicDto, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:topic:update');
    await this.assertTopicExists(id, user);
    const organizationId = getCurrentOrganizationId(user);
    const updated = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationTopic.update({ where: { id }, data: { ...(dto.name && { name: dto.name.trim() }), ...(dto.description !== undefined && { description: dto.description.trim() || null }), ...(dto.category && { category: dto.category }) } }));
    await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-topic', entityId: id, action: 'collaboration.topic_updated', after: updated });
    return updated;
  }

  async archiveTopic(id: string, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:topic:delete');
    await this.assertTopicExists(id, user); const organizationId = getCurrentOrganizationId(user); const archivedAt = new Date();
    await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationTopic.update({ where: { id }, data: { archivedAt, channels: { updateMany: { where: {}, data: { archivedAt } } } } }));
    await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-topic', entityId: id, action: 'collaboration.topic_archived' });
    return { id, archivedAt };
  }

  async createChannel(topicId: string, dto: CreateCollaborationChannelDto, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:channel:create');
    await this.assertTopicExists(topicId, user); const organizationId = getCurrentOrganizationId(user);
    const memberIds = [...new Set([user.userId, ...(dto.initialMemberIds ?? [])])];
    await this.assertActiveUsers(memberIds, organizationId, user);
    try {
      const channel = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannel.create({ data: { organizationId, topicId, name: dto.name.trim(), description: dto.description?.trim() || null, visibility: dto.visibility, createdById: user.userId, members: { create: memberIds.map((userId) => ({ userId, role: userId === user.userId ? CollaborationChannelMemberRole.OWNER : CollaborationChannelMemberRole.MEMBER, addedById: user.userId })) } }, include: { members: true } }));
      await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: channel.id, action: 'collaboration.channel_created', after: channel });
      return channel;
    } catch (error) { this.rethrowUnique(error, 'کانالی با این نام وجود دارد'); }
  }

  async getChannel(id: string, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:view');
    const channel = await this.access.assertReadable(id, user);
    const members = await this.loadChannelMembers(id, user);
    const role = channel.members[0]?.role ?? (channel.visibility === 'PUBLIC' ? 'MEMBER' : null);
    return { ...channel, currentUserRole: role, isMember: channel.members.length > 0, memberCount: members.length, capabilities: { canManage: this.hasPermission(user, 'collaboration:channel:update') || this.hasPermission(user, 'collaboration:channel:delete'), canPost: true, canManageMembers: this.hasPermission(user, 'collaboration:member:manage') } };
  }

  async updateChannel(id: string, dto: UpdateCollaborationChannelDto, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:channel:update');
    await this.access.assertReadable(id, user);
    if (dto.topicId) await this.assertTopicExists(dto.topicId, user);
    const organizationId = getCurrentOrganizationId(user);
    try {
      const updated = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannel.update({ where: { id }, data: { ...(dto.name && { name: dto.name.trim() }), ...(dto.description !== undefined && { description: dto.description.trim() || null }), ...(dto.visibility && { visibility: dto.visibility }), ...(dto.topicId && { topicId: dto.topicId }) } }));
      await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.channel_updated', after: updated });
      return updated;
    } catch (error) { this.rethrowUnique(error, 'کانالی با این نام در موضوع انتخاب‌شده وجود دارد'); }
  }

  async archiveChannel(id: string, user: CurrentUserPayload) { this.requirePermission(user, 'collaboration:channel:delete'); await this.access.assertReadable(id, user); const organizationId = getCurrentOrganizationId(user); const archivedAt = new Date(); await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannel.update({ where: { id }, data: { archivedAt } })); await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.channel_archived' }); return { id, archivedAt }; }

  async joinPublicChannel(id: string, user: CurrentUserPayload) { this.requirePermission(user, 'collaboration:view'); const channel = await this.access.assertReadable(id, user); if (channel.visibility !== CollaborationChannelVisibility.PUBLIC) throw new NotFoundException('کانال یافت نشد'); return this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannelMember.upsert({ where: { channelId_userId: { channelId: id, userId: user.userId } }, create: { channelId: id, userId: user.userId, role: 'MEMBER', addedById: user.userId }, update: {} })); }

  async getMembers(id: string, user: CurrentUserPayload) { this.requirePermission(user, 'collaboration:view'); await this.access.assertReadable(id, user); return { data: await this.loadChannelMembers(id, user) }; }
  private async loadChannelMembers(id: string, user: CurrentUserPayload) { const rows = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannelMember.findMany({ where: { channelId: id }, include: { user: { select: { id: true, fullName: true, email: true, avatarObjectKey: true, team: true, lastSeenAt: true, isActive: true } } }, orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }] })); return this.mapChannelMembers(rows); }

  async overview(user: CurrentUserPayload, category?: CollaborationTopicCategory) {
    this.requirePermission(user, 'collaboration:view');
    const organizationId = getCurrentOrganizationId(user);
    const now = new Date();
    return this.prisma.withTenantTransaction(tenantScope.require(user), async (tx) => {
      const channels = await this.accessibleCollaborationChannels(tx, organizationId, user.userId, category);
      const channelIds = channels.map((channel) => channel.id);
      const [unread, unanswered, activityRows] = await Promise.all([
        this.unreadByChannel(tx, organizationId, user.userId, channelIds),
        this.unansweredCountsByChannel(tx, organizationId, channelIds),
        this.activity24hRows(tx, organizationId, channelIds, now),
      ]);
      const categories = new Map<CollaborationTopicCategory, { category: CollaborationTopicCategory; topicIds: Set<string>; channelCount: number; unreadCount: number; openQuestionCount: number }>();
      for (const category of [CollaborationTopicCategory.TENDER, CollaborationTopicCategory.INTERNAL, CollaborationTopicCategory.TECHNICAL]) {
        categories.set(category, { category, topicIds: new Set(), channelCount: 0, unreadCount: 0, openQuestionCount: 0 });
      }
      const topicIds = new Set<string>();
      let unreadCount = 0;
      let unreadChannelCount = 0;
      let openQuestionCount = 0;
      for (const channel of channels) {
        const channelUnread = unread.get(channel.id) ?? 0;
        const channelQuestions = unanswered.get(channel.id) ?? 0;
        topicIds.add(channel.topicId);
        unreadCount += channelUnread;
        openQuestionCount += channelQuestions;
        if (channelUnread > 0) unreadChannelCount += 1;
        const categoryStats = categories.get(channel.topic.category);
        if (categoryStats) {
          categoryStats.topicIds.add(channel.topicId);
          categoryStats.channelCount += 1;
          categoryStats.unreadCount += channelUnread;
          categoryStats.openQuestionCount += channelQuestions;
        }
      }
      const activity24h = this.buildActivityBuckets(now, activityRows);
      const peak = activity24h.reduce<ActivityHourRow | null>((best, bucket) => bucket.unansweredCount > (best?.unansweredCount ?? 0) ? bucket : best, null);
      return {
        generatedAt: now.toISOString(),
        today: {
          topicCount: topicIds.size,
          channelCount: channels.length,
          unreadCount,
          unreadChannelCount,
          openQuestionCount,
          attentionCount: openQuestionCount + unreadChannelCount,
        },
        categories: [...categories.values()].map((category) => ({
          category: category.category,
          topicCount: category.topicIds.size,
          channelCount: category.channelCount,
          unreadCount: category.unreadCount,
          openQuestionCount: category.openQuestionCount,
        })),
        activity24h,
        peakUnanswered: peak && peak.unansweredCount > 0 ? { hourStart: peak.hourStart, count: peak.unansweredCount } : null,
      };
    });
  }

  async attention(user: CurrentUserPayload, query: CollaborationAttentionQueryDto) {
    this.requirePermission(user, 'collaboration:view');
    const organizationId = getCurrentOrganizationId(user);
    const now = new Date();
    const limit = query.limit ?? 20;
    return this.prisma.withTenantTransaction(tenantScope.require(user), async (tx) => {
      const channels = await this.accessibleCollaborationChannels(tx, organizationId, user.userId, query.category);
      if (!channels.length) return { generatedAt: now.toISOString(), totals: { total: 0, unansweredQuestions: 0, unreadChannels: 0 }, items: [] };
      const channelMap = new Map(channels.map((channel) => [channel.id, channel]));
      const channelIds = channels.map((channel) => channel.id);
      const [unread, unanswered, questionRows, latestMessages] = await Promise.all([
        this.unreadByChannel(tx, organizationId, user.userId, channelIds),
        this.unansweredCountsByChannel(tx, organizationId, channelIds),
        tx.conversationMessage.findMany({
          where: { organizationId, thread: { entityType: ConversationEntityType.COLLABORATION_CHANNEL, entityId: { in: channelIds } }, type: ConversationMessageType.QUESTION, deletedAt: null, replies: { none: { deletedAt: null } } },
          select: { id: true, body: true, createdAt: true, author: { select: { id: true, fullName: true } }, thread: { select: { entityId: true } } },
          orderBy: { createdAt: 'asc' },
          take: 50,
        }),
        this.latestChannelMessages(tx, organizationId, channelIds),
      ]);
      const questionItems = questionRows.flatMap((message) => {
        const channel = channelMap.get(message.thread.entityId);
        if (!channel) return [];
        return [{
          id: `question:${message.id}`,
          kind: 'UNANSWERED_QUESTION' as const,
          messageId: message.id,
          channelId: channel.id,
          channelName: channel.name,
          topicId: channel.topic.id,
          topicName: channel.topic.name,
          category: channel.topic.category,
          visibility: channel.visibility,
          excerpt: this.truncate(this.compactText(message.body), 160),
          author: message.author ?? null,
          createdAt: message.createdAt.toISOString(),
          waitingMinutes: this.waitingMinutes(message.createdAt, now),
          unreadCount: unread.get(channel.id) ?? 0,
          suggestedAction: 'OPEN_CHANNEL' as const,
        }];
      });
      const unreadChannelItems = channels
        .filter((channel) => (unread.get(channel.id) ?? 0) > 0)
        .map((channel) => {
          const lastMessage = latestMessages.get(channel.id) ?? null;
          return {
            id: `channel:${channel.id}`,
            kind: 'UNREAD_CHANNEL' as const,
            channelId: channel.id,
            channelName: channel.name,
            topicId: channel.topic.id,
            topicName: channel.topic.name,
            category: channel.topic.category,
            visibility: channel.visibility,
            unreadCount: unread.get(channel.id) ?? 0,
            lastMessage,
            createdAt: lastMessage?.createdAt ?? null,
            waitingMinutes: lastMessage ? this.waitingMinutes(new Date(lastMessage.createdAt), now) : null,
            suggestedAction: 'OPEN_CHANNEL' as const,
          };
        })
        .sort((left, right) => (right.createdAt ?? '').localeCompare(left.createdAt ?? ''));
      const unansweredTotal = [...unanswered.values()].reduce((sum, count) => sum + count, 0);
      return {
        generatedAt: now.toISOString(),
        totals: { total: unansweredTotal + unreadChannelItems.length, unansweredQuestions: unansweredTotal, unreadChannels: unreadChannelItems.length },
        items: [...questionItems.slice(0, limit), ...unreadChannelItems.slice(0, limit)].slice(0, limit),
      };
    });
  }

  async channelSummary(id: string, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:view');
    const organizationId = getCurrentOrganizationId(user);
    await this.access.assertReadable(id, user);
    return this.prisma.withTenantTransaction(tenantScope.require(user), async (tx) => {
      const memberRows = await tx.collaborationChannelMember.findMany({ where: { channelId: id }, include: { user: { select: { id: true, fullName: true, email: true, avatarObjectKey: true, team: true, lastSeenAt: true, isActive: true } } }, orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }] });
      const members = this.mapChannelMembers(memberRows);
      const thread = await tx.conversationThread.findUnique({ where: { organizationId_entityType_entityId: { organizationId, entityType: ConversationEntityType.COLLABORATION_CHANNEL, entityId: id } }, select: { id: true } });
      const artifactBase: Prisma.FileAttachmentWhereInput = { organizationId, deletedAt: null, links: { some: { entityType: FileAttachmentEntityType.COLLABORATION_CHANNEL, entityId: id } } };
      const [unread, messageCount, openQuestionCount, artifactTotal, imageCount, linkCount] = await Promise.all([
        this.unreadByChannel(tx, organizationId, user.userId, [id]),
        thread ? tx.conversationMessage.count({ where: { threadId: thread.id, organizationId, deletedAt: null } }) : Promise.resolve(0),
        thread ? tx.conversationMessage.count({ where: { threadId: thread.id, organizationId, type: ConversationMessageType.QUESTION, deletedAt: null, replies: { none: { deletedAt: null } } } }) : Promise.resolve(0),
        tx.fileAttachment.count({ where: artifactBase }),
        tx.fileAttachment.count({ where: { ...artifactBase, type: 'FILE', mimeType: { startsWith: 'image/' } } }),
        tx.fileAttachment.count({ where: { ...artifactBase, type: 'EXTERNAL_URL' } }),
      ]);
      return {
        channelId: id,
        generatedAt: new Date().toISOString(),
        memberCount: members.length,
        onlineCount: members.filter((member) => member.presence === 'ONLINE').length,
        awayCount: members.filter((member) => member.presence === 'AWAY').length,
        membersPreview: members.slice(0, 5).map((member) => ({ userId: member.userId, fullName: member.user.fullName, avatarObjectKey: member.user.avatarObjectKey, role: member.role, presence: member.presence })),
        messageCount,
        unreadCount: unread.get(id) ?? 0,
        openQuestionCount,
        artifactCounts: { total: artifactTotal, image: imageCount, document: Math.max(0, artifactTotal - imageCount - linkCount), link: linkCount },
      };
    });
  }

  async listArchived(user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:channel:delete');
    const organizationId = getCurrentOrganizationId(user);
    return this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannel.findMany({
      where: { organizationId, archivedAt: { not: null }, topic: { archivedAt: null } },
      select: { id: true, name: true, description: true, visibility: true, archivedAt: true, topic: { select: { id: true, name: true, category: true } } },
      orderBy: { archivedAt: 'desc' },
    }));
  }

  async restoreChannel(id: string, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:channel:delete');
    const organizationId = getCurrentOrganizationId(user);
    const result = await this.prisma.withTenantTransaction(tenantScope.require(user), async (tx) => {
      const channel = await tx.collaborationChannel.findFirst({ where: { id, organizationId }, include: { topic: { select: { archivedAt: true } } } });
      if (!channel) throw new NotFoundException('کانال یافت نشد');
      if (channel.topic.archivedAt) throw new BadRequestException('ابتدا موضوع مربوطه را بازیابی کنید');
      if (!channel.archivedAt) return { channel, changed: false };
      const restored = await tx.collaborationChannel.update({ where: { id }, data: { archivedAt: null } });
      return { channel: restored, changed: true };
    });
    if (result.changed) {
      await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.channel_restored' });
    }
    return result.channel;
  }

  async addMember(id: string, dto: AddCollaborationChannelMemberDto, user: CurrentUserPayload) { this.requirePermission(user, 'collaboration:member:manage'); await this.access.assertReadable(id, user); const organizationId = getCurrentOrganizationId(user); await this.assertActiveUsers([dto.userId], organizationId, user); try { const member = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannelMember.create({ data: { channelId: id, userId: dto.userId, role: dto.role, addedById: user.userId } })); await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.member_added', metadata: { userId: dto.userId, role: dto.role } }); return member; } catch (error) { this.rethrowUnique(error, 'کاربر قبلاً عضو کانال است'); } }

  async removeMember(id: string, memberId: string, user: CurrentUserPayload) { this.requirePermission(user, 'collaboration:member:manage'); await this.access.assertReadable(id, user); const organizationId = getCurrentOrganizationId(user); const member = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannelMember.findUnique({ where: { channelId_userId: { channelId: id, userId: memberId } } })); if (!member) throw new NotFoundException('عضو یافت نشد'); if (member.role === 'OWNER') { const owners = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannelMember.count({ where: { channelId: id, role: 'OWNER' } })); if (owners <= 1) throw new BadRequestException('آخرین مالک کانال قابل حذف نیست'); } await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationChannelMember.delete({ where: { channelId_userId: { channelId: id, userId: memberId } } })); await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.member_removed', metadata: { userId: memberId } }); return { channelId: id, userId: memberId }; }

  async addMembers(id: string, dto: BulkAddCollaborationChannelMembersDto, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:member:manage');
    await this.access.assertReadable(id, user);
    const organizationId = getCurrentOrganizationId(user);
    const userIds = [...new Set(dto.userIds)];
    if (!userIds.length) throw new BadRequestException('حداقل یک کاربر برای افزودن انتخاب کنید');
    await this.assertActiveUsers(userIds, organizationId, user);
    const role = dto.role ?? CollaborationChannelMemberRole.MEMBER;
    const result = await this.prisma.withTenantTransaction(tenantScope.require(user), async (tx) => {
      const existing = await tx.collaborationChannelMember.findMany({ where: { channelId: id, userId: { in: userIds } }, select: { userId: true } });
      const existingIds = new Set(existing.map((row) => row.userId));
      const addedUserIds = userIds.filter((userId) => !existingIds.has(userId));
      if (addedUserIds.length) {
        await tx.collaborationChannelMember.createMany({ data: addedUserIds.map((userId) => ({ channelId: id, userId, role, addedById: user.userId })) });
      }
      return { channelId: id, addedUserIds, skippedUserIds: userIds.filter((userId) => existingIds.has(userId)) };
    });
    if (result.addedUserIds.length) {
      await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.members_added', metadata: { userIds: result.addedUserIds, role } });
    }
    return result;
  }

  async updateMemberRole(id: string, memberId: string, dto: UpdateCollaborationChannelMemberRoleDto, user: CurrentUserPayload) {
    this.requirePermission(user, 'collaboration:member:manage');
    await this.access.assertReadable(id, user);
    const organizationId = getCurrentOrganizationId(user);
    const result = await this.prisma.withTenantTransaction(tenantScope.require(user), async (tx) => {
      const member = await tx.collaborationChannelMember.findUnique({ where: { channelId_userId: { channelId: id, userId: memberId } } });
      if (!member) throw new NotFoundException('عضو یافت نشد');
      if (member.role === dto.role) return { member, previousRole: member.role };
      if (member.role === CollaborationChannelMemberRole.OWNER) {
        const owners = await tx.collaborationChannelMember.count({ where: { channelId: id, role: CollaborationChannelMemberRole.OWNER } });
        if (owners <= 1) throw new BadRequestException('نقش آخرین مالک کانال قابل تغییر نیست؛ ابتدا مالک جدید تعیین کنید');
      }
      const updated = await tx.collaborationChannelMember.update({ where: { channelId_userId: { channelId: id, userId: memberId } }, data: { role: dto.role } });
      return { member: updated, previousRole: member.role };
    });
    if (result.previousRole !== result.member.role) {
      await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.member_role_updated', metadata: { userId: memberId, from: result.previousRole, to: result.member.role } });
    }
    return result.member;
  }

  async heartbeat(user: CurrentUserPayload) { this.requirePermission(user, 'collaboration:view'); const organizationId = getCurrentOrganizationId(user); const lastSeenAt = new Date(); await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.user.updateMany({ where: { id: user.userId, organizationId, isActive: true }, data: { lastSeenAt } })); return { lastSeenAt, status: 'ONLINE' }; }

  private async assertTopicExists(id: string, user: CurrentUserPayload) { const organizationId = getCurrentOrganizationId(user); const topic = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.collaborationTopic.findFirst({ where: { id, organizationId, archivedAt: null }, select: { id: true } })); if (!topic) throw new NotFoundException('موضوع یافت نشد'); return topic; }
  private async assertActiveUsers(ids: string[], organizationId: string, user: CurrentUserPayload) { const count = await this.prisma.withTenantTransaction(tenantScope.require(user), (tx) => tx.user.count({ where: { id: { in: ids }, organizationId, principalType: 'INTERNAL', isActive: true } })); if (count !== ids.length) throw new BadRequestException('یک یا چند کاربر عضو فعال این سازمان نیستند'); }
  private hasPermission(user: CurrentUserPayload, permission: string) { return Boolean(user.tenantContext?.permissions.includes(permission)); }
  private requirePermission(user: CurrentUserPayload, permission: string) { if (!this.hasPermission(user, permission)) throw new ForbiddenException(`شما دسترسی لازم برای این عملیات را ندارید: ${permission}`); }
  private presence(lastSeenAt: Date | null) { if (!lastSeenAt) return 'OFFLINE'; const age = Date.now() - lastSeenAt.getTime(); return age <= 120000 ? 'ONLINE' : age <= 600000 ? 'AWAY' : 'OFFLINE'; }
  private presentChannel(channel: any, unreadCount: number, lastMessage: CollaborationLastMessage | null = null) { return { ...channel, currentUserRole: channel.members[0]?.role ?? null, isMember: channel.members.length > 0, memberCount: channel._count?.members ?? 0, unreadCount, lastMessage, members: undefined, _count: undefined }; }
  private async latestChannelMessages(tx: Prisma.TransactionClient, organizationId: string, channelIds: string[]) {
    if (!channelIds.length) return new Map<string, CollaborationLastMessage>();
    const threads = await tx.conversationThread.findMany({
      where: { organizationId, entityType: ConversationEntityType.COLLABORATION_CHANNEL, entityId: { in: channelIds } },
      select: {
        entityId: true,
        messages: {
          where: { deletedAt: null },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { id: true, body: true, createdAt: true, type: true, senderType: true, author: { select: { id: true, fullName: true } } },
        },
      },
    });
    return new Map(threads.flatMap((thread) => thread.messages[0] ? [[thread.entityId, this.summarizeLastMessage(thread.messages[0])] as const] : []));
  }
  private summarizeLastMessage(message: { id: string; body: string; createdAt: Date; type: string; senderType: string; author: { id: string; fullName: string } | null }): CollaborationLastMessage {
    const raw = typeof message.body === 'string' ? message.body.trim().replace(/\s+/g, ' ') : '';
    const text = raw || 'پیوست';
    const preview = text.length > 140 ? `${text.slice(0, 140)}…` : text;
    return {
      id: message.id,
      preview,
      createdAt: message.createdAt.toISOString(),
      type: message.type,
      senderType: message.senderType,
      author: message.author ? { id: message.author.id, fullName: message.author.fullName } : null,
    };
  }
  private async unreadByChannel(tx: Prisma.TransactionClient, organizationId: string, userId: string, channelIds: string[]) { if (!channelIds.length) return new Map<string, number>(); const rows = await tx.$queryRaw<Array<{ channelId: string; count: number }>>(Prisma.sql`SELECT t."entityId" AS "channelId", COUNT(m.id)::int AS count FROM "conversation_threads" t JOIN "conversation_messages" m ON m."threadId" = t.id AND m."deletedAt" IS NULL AND m."authorId" IS DISTINCT FROM ${userId} LEFT JOIN "conversation_participants" p ON p."threadId" = t.id AND p."userId" = ${userId} WHERE t."organizationId" = ${organizationId} AND t."entityType" = ${ConversationEntityType.COLLABORATION_CHANNEL}::"ConversationEntityType" AND t."entityId" IN (${Prisma.join(channelIds)}) AND (p."lastReadAt" IS NULL OR m."createdAt" > p."lastReadAt") GROUP BY t."entityId"`); return new Map(rows.map((row) => [row.channelId, Number(row.count)])); }
  private mapChannelMembers(rows: any[]) { return rows.map((row) => ({ ...row, presence: this.presence(row.user.lastSeenAt) })); }
  private categoryWhere(category?: CollaborationTopicCategory): Prisma.CollaborationTopicWhereInput {
    if (category) return { category };
    return { category: { in: [CollaborationTopicCategory.TENDER, CollaborationTopicCategory.INTERNAL] } };
  }
  private accessibleCollaborationChannels(tx: Prisma.TransactionClient, organizationId: string, userId: string, category?: CollaborationTopicCategory): Promise<AccessibleCollaborationChannel[]> {
    return tx.collaborationChannel.findMany({
      where: { organizationId, archivedAt: null, topic: { archivedAt: null, ...this.categoryWhere(category) }, OR: [{ visibility: CollaborationChannelVisibility.PUBLIC }, { members: { some: { userId } } }] },
      select: { id: true, name: true, description: true, visibility: true, topicId: true, topic: { select: { id: true, name: true, description: true, category: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }
  private async unansweredCountsByChannel(tx: Prisma.TransactionClient, organizationId: string, channelIds: string[]) {
    if (!channelIds.length) return new Map<string, number>();
    const rows = await tx.$queryRaw<Array<{ channelId: string; count: number }>>(Prisma.sql`
      SELECT t."entityId" AS "channelId", COUNT(q.id)::int AS count
      FROM "conversation_messages" q
      JOIN "conversation_threads" t ON t.id = q."threadId"
      WHERE t."organizationId" = ${organizationId}
        AND t."entityType" = ${ConversationEntityType.COLLABORATION_CHANNEL}::"ConversationEntityType"
        AND t."entityId" IN (${Prisma.join(channelIds)})
        AND q.type = ${ConversationMessageType.QUESTION}::"ConversationMessageType"
        AND q."deletedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "conversation_messages" reply
          WHERE reply."parentMessageId" = q.id AND reply."deletedAt" IS NULL
        )
      GROUP BY t."entityId"
    `);
    return new Map(rows.map((row) => [row.channelId, Number(row.count)]));
  }
  private async activity24hRows(tx: Prisma.TransactionClient, organizationId: string, channelIds: string[], now: Date): Promise<ActivityHourRow[]> {
    if (!channelIds.length) return [];
    const hourMs = 3_600_000;
    const currentHourStart = Math.floor(now.getTime() / hourMs) * hourMs;
    const windowStart = new Date(currentHourStart - 23 * hourMs);
    const windowEnd = new Date(currentHourStart + hourMs);
    return tx.$queryRaw<ActivityHourRow[]>(Prisma.sql`
      SELECT to_char(date_trunc('hour', m."createdAt"), 'YYYY-MM-DD"T"HH24:00:00.000"Z"') AS "hourStart",
             COUNT(*)::int AS "messageCount",
             (COUNT(*) FILTER (WHERE m.type = ${ConversationMessageType.QUESTION}::"ConversationMessageType"))::int AS "questionCount",
             (COUNT(*) FILTER (
               WHERE m.type = ${ConversationMessageType.QUESTION}::"ConversationMessageType"
                 AND NOT EXISTS (
                   SELECT 1 FROM "conversation_messages" reply
                   WHERE reply."parentMessageId" = m.id AND reply."deletedAt" IS NULL
                 )
             ))::int AS "unansweredCount"
      FROM "conversation_messages" m
      JOIN "conversation_threads" t ON t.id = m."threadId"
      WHERE t."organizationId" = ${organizationId}
        AND t."entityType" = ${ConversationEntityType.COLLABORATION_CHANNEL}::"ConversationEntityType"
        AND t."entityId" IN (${Prisma.join(channelIds)})
        AND m."deletedAt" IS NULL
        AND m."createdAt" >= ${windowStart}
        AND m."createdAt" < ${windowEnd}
      GROUP BY date_trunc('hour', m."createdAt")
    `);
  }
  private buildActivityBuckets(now: Date, rows: ActivityHourRow[]): ActivityHourRow[] {
    const hourMs = 3_600_000;
    const currentHourStart = Math.floor(now.getTime() / hourMs) * hourMs;
    const windowStart = currentHourStart - 23 * hourMs;
    const byHour = new Map(rows.map((row) => [row.hourStart, row]));
    return Array.from({ length: 24 }, (_, index) => {
      const hourStart = new Date(windowStart + index * hourMs).toISOString();
      const row = byHour.get(hourStart);
      return { hourStart, messageCount: Number(row?.messageCount ?? 0), questionCount: Number(row?.questionCount ?? 0), unansweredCount: Number(row?.unansweredCount ?? 0) };
    });
  }
  private compactText(value: string | null | undefined) { return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''; }
  private truncate(text: string, max: number) { return text.length > max ? `${text.slice(0, max)}…` : text; }
  private waitingMinutes(date: Date, now: Date) { return Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000)); }
  private rethrowUnique(error: unknown, message: string): never { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException(message); throw error; }
}
