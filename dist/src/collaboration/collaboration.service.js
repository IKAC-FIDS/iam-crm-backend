"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CollaborationService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const audit_log_service_1 = require("../audit-log/audit-log.service");
const tenant_scope_util_1 = require("../common/tenant/tenant-scope.util");
const prisma_service_1 = require("../prisma/prisma.service");
const collaboration_access_service_1 = require("./collaboration-access.service");
let CollaborationService = class CollaborationService {
    constructor(prisma, access, audit) {
        this.prisma = prisma;
        this.access = access;
        this.audit = audit;
    }
    async listTopics(user, category) {
        this.requirePermission(user, 'collaboration:view');
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        return this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), async (tx) => {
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
    async createTopic(dto, user) {
        this.requirePermission(user, 'collaboration:topic:create');
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const name = dto.name.trim();
        try {
            const topic = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationTopic.create({
                data: { organizationId, name, description: dto.description?.trim() || null, category: dto.category, createdById: user.userId, channels: { create: { organizationId, name: 'عمومی', visibility: 'PUBLIC', createdById: user.userId, members: { create: { userId: user.userId, role: 'OWNER', addedById: user.userId } } } } },
                include: { channels: { include: { members: true } } },
            }));
            await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-topic', entityId: topic.id, action: 'collaboration.topic_created', after: topic });
            return topic;
        }
        catch (error) {
            this.rethrowUnique(error, 'موضوعی با این نام وجود دارد');
        }
    }
    async getTopic(id, user) {
        this.requirePermission(user, 'collaboration:view');
        const result = await this.listTopics(user);
        const topic = result.data.find((item) => item.id === id);
        if (!topic)
            throw new common_1.NotFoundException('موضوع یافت نشد');
        return topic;
    }
    async updateTopic(id, dto, user) {
        this.requirePermission(user, 'collaboration:topic:update');
        await this.assertTopicExists(id, user);
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const updated = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationTopic.update({ where: { id }, data: { ...(dto.name && { name: dto.name.trim() }), ...(dto.description !== undefined && { description: dto.description.trim() || null }), ...(dto.category && { category: dto.category }) } }));
        await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-topic', entityId: id, action: 'collaboration.topic_updated', after: updated });
        return updated;
    }
    async archiveTopic(id, user) {
        this.requirePermission(user, 'collaboration:topic:delete');
        await this.assertTopicExists(id, user);
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const archivedAt = new Date();
        await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationTopic.update({ where: { id }, data: { archivedAt, channels: { updateMany: { where: {}, data: { archivedAt } } } } }));
        await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-topic', entityId: id, action: 'collaboration.topic_archived' });
        return { id, archivedAt };
    }
    async createChannel(topicId, dto, user) {
        this.requirePermission(user, 'collaboration:channel:create');
        await this.assertTopicExists(topicId, user);
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const memberIds = [...new Set([user.userId, ...(dto.initialMemberIds ?? [])])];
        await this.assertActiveUsers(memberIds, organizationId, user);
        try {
            const channel = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannel.create({ data: { organizationId, topicId, name: dto.name.trim(), description: dto.description?.trim() || null, visibility: dto.visibility, createdById: user.userId, members: { create: memberIds.map((userId) => ({ userId, role: userId === user.userId ? client_1.CollaborationChannelMemberRole.OWNER : client_1.CollaborationChannelMemberRole.MEMBER, addedById: user.userId })) } }, include: { members: true } }));
            await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: channel.id, action: 'collaboration.channel_created', after: channel });
            return channel;
        }
        catch (error) {
            this.rethrowUnique(error, 'کانالی با این نام وجود دارد');
        }
    }
    async getChannel(id, user) {
        this.requirePermission(user, 'collaboration:view');
        const channel = await this.access.assertReadable(id, user);
        const members = await this.loadChannelMembers(id, user);
        const role = channel.members[0]?.role ?? (channel.visibility === 'PUBLIC' ? 'MEMBER' : null);
        return { ...channel, currentUserRole: role, isMember: channel.members.length > 0, memberCount: members.length, capabilities: { canManage: this.hasPermission(user, 'collaboration:channel:update') || this.hasPermission(user, 'collaboration:channel:delete'), canPost: true, canManageMembers: this.hasPermission(user, 'collaboration:member:manage') } };
    }
    async updateChannel(id, dto, user) {
        this.requirePermission(user, 'collaboration:channel:update');
        await this.access.assertReadable(id, user);
        if (dto.topicId)
            await this.assertTopicExists(dto.topicId, user);
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        try {
            const updated = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannel.update({ where: { id }, data: { ...(dto.name && { name: dto.name.trim() }), ...(dto.description !== undefined && { description: dto.description.trim() || null }), ...(dto.visibility && { visibility: dto.visibility }), ...(dto.topicId && { topicId: dto.topicId }) } }));
            await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.channel_updated', after: updated });
            return updated;
        }
        catch (error) {
            this.rethrowUnique(error, 'کانالی با این نام در موضوع انتخاب‌شده وجود دارد');
        }
    }
    async archiveChannel(id, user) { this.requirePermission(user, 'collaboration:channel:delete'); await this.access.assertReadable(id, user); const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user); const archivedAt = new Date(); await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannel.update({ where: { id }, data: { archivedAt } })); await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.channel_archived' }); return { id, archivedAt }; }
    async joinPublicChannel(id, user) { this.requirePermission(user, 'collaboration:view'); const channel = await this.access.assertReadable(id, user); if (channel.visibility !== client_1.CollaborationChannelVisibility.PUBLIC)
        throw new common_1.NotFoundException('کانال یافت نشد'); return this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannelMember.upsert({ where: { channelId_userId: { channelId: id, userId: user.userId } }, create: { channelId: id, userId: user.userId, role: 'MEMBER', addedById: user.userId }, update: {} })); }
    async getMembers(id, user) { this.requirePermission(user, 'collaboration:view'); await this.access.assertReadable(id, user); return { data: await this.loadChannelMembers(id, user) }; }
    async loadChannelMembers(id, user) { const rows = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannelMember.findMany({ where: { channelId: id }, include: { user: { select: { id: true, fullName: true, email: true, avatarObjectKey: true, team: true, lastSeenAt: true, isActive: true } } }, orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }] })); return this.mapChannelMembers(rows); }
    async overview(user) {
        this.requirePermission(user, 'collaboration:view');
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const now = new Date();
        return this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), async (tx) => {
            const channels = await this.accessibleCollaborationChannels(tx, organizationId, user.userId);
            const channelIds = channels.map((channel) => channel.id);
            const [unread, unanswered, activityRows] = await Promise.all([
                this.unreadByChannel(tx, organizationId, user.userId, channelIds),
                this.unansweredCountsByChannel(tx, organizationId, channelIds),
                this.activity24hRows(tx, organizationId, channelIds, now),
            ]);
            const categories = new Map();
            for (const category of [client_1.CollaborationTopicCategory.TENDER, client_1.CollaborationTopicCategory.INTERNAL]) {
                categories.set(category, { category, topicIds: new Set(), channelCount: 0, unreadCount: 0, openQuestionCount: 0 });
            }
            const topicIds = new Set();
            let unreadCount = 0;
            let unreadChannelCount = 0;
            let openQuestionCount = 0;
            for (const channel of channels) {
                const channelUnread = unread.get(channel.id) ?? 0;
                const channelQuestions = unanswered.get(channel.id) ?? 0;
                topicIds.add(channel.topicId);
                unreadCount += channelUnread;
                openQuestionCount += channelQuestions;
                if (channelUnread > 0)
                    unreadChannelCount += 1;
                const category = categories.get(channel.topic.category);
                if (category) {
                    category.topicIds.add(channel.topicId);
                    category.channelCount += 1;
                    category.unreadCount += channelUnread;
                    category.openQuestionCount += channelQuestions;
                }
            }
            const activity24h = this.buildActivityBuckets(now, activityRows);
            const peak = activity24h.reduce((best, bucket) => bucket.unansweredCount > (best?.unansweredCount ?? 0) ? bucket : best, null);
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
    async attention(user, query) {
        this.requirePermission(user, 'collaboration:view');
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const now = new Date();
        const limit = query.limit ?? 20;
        return this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), async (tx) => {
            const channels = await this.accessibleCollaborationChannels(tx, organizationId, user.userId);
            if (!channels.length)
                return { generatedAt: now.toISOString(), totals: { total: 0, unansweredQuestions: 0, unreadChannels: 0 }, items: [] };
            const channelMap = new Map(channels.map((channel) => [channel.id, channel]));
            const channelIds = channels.map((channel) => channel.id);
            const [unread, unanswered, questionRows, latestMessages] = await Promise.all([
                this.unreadByChannel(tx, organizationId, user.userId, channelIds),
                this.unansweredCountsByChannel(tx, organizationId, channelIds),
                tx.conversationMessage.findMany({
                    where: { organizationId, thread: { entityType: client_1.ConversationEntityType.COLLABORATION_CHANNEL, entityId: { in: channelIds } }, type: client_1.ConversationMessageType.QUESTION, deletedAt: null, replies: { none: { deletedAt: null } } },
                    select: { id: true, body: true, createdAt: true, author: { select: { id: true, fullName: true } }, thread: { select: { entityId: true } } },
                    orderBy: { createdAt: 'asc' },
                    take: 50,
                }),
                this.latestChannelMessages(tx, organizationId, channelIds),
            ]);
            const questionItems = questionRows.flatMap((message) => {
                const channel = channelMap.get(message.thread.entityId);
                if (!channel)
                    return [];
                return [{
                        id: `question:${message.id}`,
                        kind: 'UNANSWERED_QUESTION',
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
                        suggestedAction: 'OPEN_CHANNEL',
                    }];
            });
            const unreadChannelItems = channels
                .filter((channel) => (unread.get(channel.id) ?? 0) > 0)
                .map((channel) => {
                const lastMessage = latestMessages.get(channel.id) ?? null;
                return {
                    id: `channel:${channel.id}`,
                    kind: 'UNREAD_CHANNEL',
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
                    suggestedAction: 'OPEN_CHANNEL',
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
    async channelSummary(id, user) {
        this.requirePermission(user, 'collaboration:view');
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        await this.access.assertReadable(id, user);
        return this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), async (tx) => {
            const memberRows = await tx.collaborationChannelMember.findMany({ where: { channelId: id }, include: { user: { select: { id: true, fullName: true, email: true, avatarObjectKey: true, team: true, lastSeenAt: true, isActive: true } } }, orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }] });
            const members = this.mapChannelMembers(memberRows);
            const thread = await tx.conversationThread.findUnique({ where: { organizationId_entityType_entityId: { organizationId, entityType: client_1.ConversationEntityType.COLLABORATION_CHANNEL, entityId: id } }, select: { id: true } });
            const artifactBase = { organizationId, deletedAt: null, links: { some: { entityType: client_1.FileAttachmentEntityType.COLLABORATION_CHANNEL, entityId: id } } };
            const [unread, messageCount, openQuestionCount, artifactTotal, imageCount, linkCount] = await Promise.all([
                this.unreadByChannel(tx, organizationId, user.userId, [id]),
                thread ? tx.conversationMessage.count({ where: { threadId: thread.id, organizationId, deletedAt: null } }) : Promise.resolve(0),
                thread ? tx.conversationMessage.count({ where: { threadId: thread.id, organizationId, type: client_1.ConversationMessageType.QUESTION, deletedAt: null, replies: { none: { deletedAt: null } } } }) : Promise.resolve(0),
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
    async listArchived(user) {
        this.requirePermission(user, 'collaboration:channel:delete');
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        return this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannel.findMany({
            where: { organizationId, archivedAt: { not: null }, topic: { archivedAt: null } },
            select: { id: true, name: true, description: true, visibility: true, archivedAt: true, topic: { select: { id: true, name: true, category: true } } },
            orderBy: { archivedAt: 'desc' },
        }));
    }
    async restoreChannel(id, user) {
        this.requirePermission(user, 'collaboration:channel:delete');
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const result = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), async (tx) => {
            const channel = await tx.collaborationChannel.findFirst({ where: { id, organizationId }, include: { topic: { select: { archivedAt: true } } } });
            if (!channel)
                throw new common_1.NotFoundException('کانال یافت نشد');
            if (channel.topic.archivedAt)
                throw new common_1.BadRequestException('ابتدا موضوع مربوطه را بازیابی کنید');
            if (!channel.archivedAt)
                return { channel, changed: false };
            const restored = await tx.collaborationChannel.update({ where: { id }, data: { archivedAt: null } });
            return { channel: restored, changed: true };
        });
        if (result.changed) {
            await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.channel_restored' });
        }
        return result.channel;
    }
    async addMember(id, dto, user) { this.requirePermission(user, 'collaboration:member:manage'); await this.access.assertReadable(id, user); const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user); await this.assertActiveUsers([dto.userId], organizationId, user); try {
        const member = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannelMember.create({ data: { channelId: id, userId: dto.userId, role: dto.role, addedById: user.userId } }));
        await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.member_added', metadata: { userId: dto.userId, role: dto.role } });
        return member;
    }
    catch (error) {
        this.rethrowUnique(error, 'کاربر قبلاً عضو کانال است');
    } }
    async removeMember(id, memberId, user) { this.requirePermission(user, 'collaboration:member:manage'); await this.access.assertReadable(id, user); const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user); const member = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannelMember.findUnique({ where: { channelId_userId: { channelId: id, userId: memberId } } })); if (!member)
        throw new common_1.NotFoundException('عضو یافت نشد'); if (member.role === 'OWNER') {
        const owners = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannelMember.count({ where: { channelId: id, role: 'OWNER' } }));
        if (owners <= 1)
            throw new common_1.BadRequestException('آخرین مالک کانال قابل حذف نیست');
    } await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationChannelMember.delete({ where: { channelId_userId: { channelId: id, userId: memberId } } })); await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.member_removed', metadata: { userId: memberId } }); return { channelId: id, userId: memberId }; }
    async addMembers(id, dto, user) {
        this.requirePermission(user, 'collaboration:member:manage');
        await this.access.assertReadable(id, user);
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const userIds = [...new Set(dto.userIds)];
        if (!userIds.length)
            throw new common_1.BadRequestException('حداقل یک کاربر برای افزودن انتخاب کنید');
        await this.assertActiveUsers(userIds, organizationId, user);
        const role = dto.role ?? client_1.CollaborationChannelMemberRole.MEMBER;
        const result = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), async (tx) => {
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
    async updateMemberRole(id, memberId, dto, user) {
        this.requirePermission(user, 'collaboration:member:manage');
        await this.access.assertReadable(id, user);
        const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user);
        const result = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), async (tx) => {
            const member = await tx.collaborationChannelMember.findUnique({ where: { channelId_userId: { channelId: id, userId: memberId } } });
            if (!member)
                throw new common_1.NotFoundException('عضو یافت نشد');
            if (member.role === dto.role)
                return { member, previousRole: member.role };
            if (member.role === client_1.CollaborationChannelMemberRole.OWNER) {
                const owners = await tx.collaborationChannelMember.count({ where: { channelId: id, role: client_1.CollaborationChannelMemberRole.OWNER } });
                if (owners <= 1)
                    throw new common_1.BadRequestException('نقش آخرین مالک کانال قابل تغییر نیست؛ ابتدا مالک جدید تعیین کنید');
            }
            const updated = await tx.collaborationChannelMember.update({ where: { channelId_userId: { channelId: id, userId: memberId } }, data: { role: dto.role } });
            return { member: updated, previousRole: member.role };
        });
        if (result.previousRole !== result.member.role) {
            await this.audit.recordTenantEvent({ actorId: user.userId, organizationId, entityType: 'collaboration-channel', entityId: id, action: 'collaboration.member_role_updated', metadata: { userId: memberId, from: result.previousRole, to: result.member.role } });
        }
        return result.member;
    }
    async heartbeat(user) { this.requirePermission(user, 'collaboration:view'); const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user); const lastSeenAt = new Date(); await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.user.updateMany({ where: { id: user.userId, organizationId, isActive: true }, data: { lastSeenAt } })); return { lastSeenAt, status: 'ONLINE' }; }
    async assertTopicExists(id, user) { const organizationId = (0, tenant_scope_util_1.getCurrentOrganizationId)(user); const topic = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.collaborationTopic.findFirst({ where: { id, organizationId, archivedAt: null }, select: { id: true } })); if (!topic)
        throw new common_1.NotFoundException('موضوع یافت نشد'); return topic; }
    async assertActiveUsers(ids, organizationId, user) { const count = await this.prisma.withTenantTransaction(tenant_scope_util_1.tenantScope.require(user), (tx) => tx.user.count({ where: { id: { in: ids }, organizationId, principalType: 'INTERNAL', isActive: true } })); if (count !== ids.length)
        throw new common_1.BadRequestException('یک یا چند کاربر عضو فعال این سازمان نیستند'); }
    hasPermission(user, permission) { return Boolean(user.tenantContext?.permissions.includes(permission)); }
    requirePermission(user, permission) { if (!this.hasPermission(user, permission))
        throw new common_1.ForbiddenException(`شما دسترسی لازم برای این عملیات را ندارید: ${permission}`); }
    presence(lastSeenAt) { if (!lastSeenAt)
        return 'OFFLINE'; const age = Date.now() - lastSeenAt.getTime(); return age <= 120000 ? 'ONLINE' : age <= 600000 ? 'AWAY' : 'OFFLINE'; }
    presentChannel(channel, unreadCount, lastMessage = null) { return { ...channel, currentUserRole: channel.members[0]?.role ?? null, isMember: channel.members.length > 0, memberCount: channel._count?.members ?? 0, unreadCount, lastMessage, members: undefined, _count: undefined }; }
    async latestChannelMessages(tx, organizationId, channelIds) {
        if (!channelIds.length)
            return new Map();
        const threads = await tx.conversationThread.findMany({
            where: { organizationId, entityType: client_1.ConversationEntityType.COLLABORATION_CHANNEL, entityId: { in: channelIds } },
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
        return new Map(threads.flatMap((thread) => thread.messages[0] ? [[thread.entityId, this.summarizeLastMessage(thread.messages[0])]] : []));
    }
    summarizeLastMessage(message) {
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
    async unreadByChannel(tx, organizationId, userId, channelIds) { if (!channelIds.length)
        return new Map(); const rows = await tx.$queryRaw(client_1.Prisma.sql `SELECT t."entityId" AS "channelId", COUNT(m.id)::int AS count FROM "conversation_threads" t JOIN "conversation_messages" m ON m."threadId" = t.id AND m."deletedAt" IS NULL AND m."authorId" IS DISTINCT FROM ${userId} LEFT JOIN "conversation_participants" p ON p."threadId" = t.id AND p."userId" = ${userId} WHERE t."organizationId" = ${organizationId} AND t."entityType" = ${client_1.ConversationEntityType.COLLABORATION_CHANNEL}::"ConversationEntityType" AND t."entityId" IN (${client_1.Prisma.join(channelIds)}) AND (p."lastReadAt" IS NULL OR m."createdAt" > p."lastReadAt") GROUP BY t."entityId"`); return new Map(rows.map((row) => [row.channelId, Number(row.count)])); }
    mapChannelMembers(rows) { return rows.map((row) => ({ ...row, presence: this.presence(row.user.lastSeenAt) })); }
    accessibleCollaborationChannels(tx, organizationId, userId) {
        return tx.collaborationChannel.findMany({
            where: { organizationId, archivedAt: null, topic: { archivedAt: null }, OR: [{ visibility: client_1.CollaborationChannelVisibility.PUBLIC }, { members: { some: { userId } } }] },
            select: { id: true, name: true, description: true, visibility: true, topicId: true, topic: { select: { id: true, name: true, description: true, category: true } } },
            orderBy: { createdAt: 'asc' },
        });
    }
    async unansweredCountsByChannel(tx, organizationId, channelIds) {
        if (!channelIds.length)
            return new Map();
        const rows = await tx.$queryRaw(client_1.Prisma.sql `
      SELECT t."entityId" AS "channelId", COUNT(q.id)::int AS count
      FROM "conversation_messages" q
      JOIN "conversation_threads" t ON t.id = q."threadId"
      WHERE t."organizationId" = ${organizationId}
        AND t."entityType" = ${client_1.ConversationEntityType.COLLABORATION_CHANNEL}::"ConversationEntityType"
        AND t."entityId" IN (${client_1.Prisma.join(channelIds)})
        AND q.type = ${client_1.ConversationMessageType.QUESTION}::"ConversationMessageType"
        AND q."deletedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "conversation_messages" reply
          WHERE reply."parentMessageId" = q.id AND reply."deletedAt" IS NULL
        )
      GROUP BY t."entityId"
    `);
        return new Map(rows.map((row) => [row.channelId, Number(row.count)]));
    }
    async activity24hRows(tx, organizationId, channelIds, now) {
        if (!channelIds.length)
            return [];
        const hourMs = 3_600_000;
        const currentHourStart = Math.floor(now.getTime() / hourMs) * hourMs;
        const windowStart = new Date(currentHourStart - 23 * hourMs);
        const windowEnd = new Date(currentHourStart + hourMs);
        return tx.$queryRaw(client_1.Prisma.sql `
      SELECT to_char(date_trunc('hour', m."createdAt"), 'YYYY-MM-DD"T"HH24:00:00.000"Z"') AS "hourStart",
             COUNT(*)::int AS "messageCount",
             (COUNT(*) FILTER (WHERE m.type = ${client_1.ConversationMessageType.QUESTION}::"ConversationMessageType"))::int AS "questionCount",
             (COUNT(*) FILTER (
               WHERE m.type = ${client_1.ConversationMessageType.QUESTION}::"ConversationMessageType"
                 AND NOT EXISTS (
                   SELECT 1 FROM "conversation_messages" reply
                   WHERE reply."parentMessageId" = m.id AND reply."deletedAt" IS NULL
                 )
             ))::int AS "unansweredCount"
      FROM "conversation_messages" m
      JOIN "conversation_threads" t ON t.id = m."threadId"
      WHERE t."organizationId" = ${organizationId}
        AND t."entityType" = ${client_1.ConversationEntityType.COLLABORATION_CHANNEL}::"ConversationEntityType"
        AND t."entityId" IN (${client_1.Prisma.join(channelIds)})
        AND m."deletedAt" IS NULL
        AND m."createdAt" >= ${windowStart}
        AND m."createdAt" < ${windowEnd}
      GROUP BY date_trunc('hour', m."createdAt")
    `);
    }
    buildActivityBuckets(now, rows) {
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
    compactText(value) { return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''; }
    truncate(text, max) { return text.length > max ? `${text.slice(0, max)}…` : text; }
    waitingMinutes(date, now) { return Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000)); }
    rethrowUnique(error, message) { if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new common_1.ConflictException(message); throw error; }
};
exports.CollaborationService = CollaborationService;
exports.CollaborationService = CollaborationService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService, collaboration_access_service_1.CollaborationAccessService, audit_log_service_1.AuditLogService])
], CollaborationService);
//# sourceMappingURL=collaboration.service.js.map