import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConversationEntityType, ConversationMessageType } from '@prisma/client';
import { validate } from 'class-validator';
import { ConversationAccessService } from '../src/conversations/conversation-access.service';
import { CreateConversationMessageDto } from '../src/conversations/dto/conversation.dto';
import { NotificationRulesService } from '../src/notification-core/notification-rules.service';
import { ConversationsService } from '../src/conversations/conversations.service';
import { tenantUser } from './helpers/tenant-user';

describe('Conversation architecture', () => {
  const companies = { assertCompanyReadable: jest.fn() };
  const tasks = { assertReadable: jest.fn() };
  const activities = { assertReadable: jest.fn() };
  const opportunities = { findOne: jest.fn() };
  const meetings = { findOne: jest.fn() };
  const collaboration = { assertReadable: jest.fn() };
  const service = new ConversationAccessService(
    companies as never,
    tasks as never,
    activities as never,
    opportunities as never,
    meetings as never,
    collaboration as never,
  );
  const user = {
    userId: 'user-1',
    tenantContext: { permissions: ['opportunity:view', 'meeting:view'] },
  } as never;

  beforeEach(() => jest.clearAllMocks());

  it('inherits Company access and resolves its responsible owner', async () => {
    companies.assertCompanyReadable.mockResolvedValue({ id: 'company-1', legalName: 'شرکت', brandName: null, ownerId: 'owner-1' });
    await expect(service.assertReadable(ConversationEntityType.COMPANY, 'company-1', user)).resolves.toEqual(expect.objectContaining({ responsibleUserIds: ['owner-1'] }));
    expect(companies.assertCompanyReadable).toHaveBeenCalledWith('company-1', user);
  });

  it('inherits Task access and resolves assignee and reviewer', async () => {
    tasks.assertReadable.mockResolvedValue({ id: 'task-1', title: 'کار', assignedToId: 'user-2', reviewerId: 'user-3' });
    await expect(service.assertReadable(ConversationEntityType.TASK, 'task-1', user)).resolves.toEqual(expect.objectContaining({ responsibleUserIds: ['user-2', 'user-3'] }));
  });

  it('inherits Activity access and resolves the activity user', async () => {
    activities.assertReadable.mockResolvedValue({ id: 'activity-1', type: 'CALL', outcome: null, notes: null, userId: 'user-4' });
    await expect(service.assertReadable(ConversationEntityType.ACTIVITY, 'activity-1', user)).resolves.toEqual(expect.objectContaining({ responsibleUserIds: ['user-4'] }));
  });

  it('inherits Opportunity access and resolves its owner', async () => {
    opportunities.findOne.mockResolvedValue({
      id: 'opportunity-1',
      title: 'فرصت فروش',
      ownerId: 'owner-1',
    });
    await expect(
      service.assertReadable(
        ConversationEntityType.OPPORTUNITY,
        'opportunity-1',
        user,
      ),
    ).resolves.toEqual(
      expect.objectContaining({ responsibleUserIds: ['owner-1'] }),
    );
  });

  it('inherits Meeting access and resolves organizer and assignees', async () => {
    meetings.findOne.mockResolvedValue({
      id: 'meeting-1',
      title: 'جلسه فروش',
      organizerId: 'organizer-1',
      assignees: [
        { userId: 'assignee-1' },
        { userId: 'organizer-1' },
      ],
    });
    await expect(
      service.assertReadable(ConversationEntityType.MEETING, 'meeting-1', user),
    ).resolves.toEqual(
      expect.objectContaining({
        responsibleUserIds: ['organizer-1', 'assignee-1'],
      }),
    );
  });

  it('routes collaboration channels through collaboration access without duplicating messaging', async () => {
    collaboration.assertReadable.mockResolvedValue({
      id: 'channel-1',
      name: 'فروش',
      topic: { name: 'پروژه IAM' },
      members: [{ role: 'MEMBER' }],
    });
    await expect(
      service.assertReadable(
        ConversationEntityType.COLLABORATION_CHANNEL,
        'channel-1',
        user,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        label: 'پروژه IAM / فروش',
        actionUrl: '/collaboration?channel=channel-1',
      }),
    );
    expect(collaboration.assertReadable).toHaveBeenCalledWith('channel-1', user);
  });

  it('routes technical collaboration channels to the Technical Center workspace', async () => {
    collaboration.assertReadable.mockResolvedValue({
      id: 'channel-tech',
      name: 'PQC',
      topic: { name: 'سامانه رمزنگاری', category: 'TECHNICAL' },
      members: [{ role: 'MEMBER' }],
    });
    await expect(
      service.assertReadable(
        ConversationEntityType.COLLABORATION_CHANNEL,
        'channel-tech',
        user,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        actionUrl: '/technical/collaboration?channel=channel-tech',
      }),
    );
  });

  it('does not expose opportunity or meeting conversations without entity view permission', async () => {
    const restrictedUser = {
      userId: 'user-1',
      tenantContext: { permissions: [] },
    } as never;
    await expect(
      service.assertReadable(
        ConversationEntityType.OPPORTUNITY,
        'opportunity-1',
        restrictedUser,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.assertReadable(
        ConversationEntityType.MEETING,
        'meeting-1',
        restrictedUser,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('defines additive uniqueness, indexes and fail-closed RLS policies', () => {
    const sql = readFileSync(join(process.cwd(), 'prisma/migrations/20260917120000_conversations/migration.sql'), 'utf8');
    expect(sql).toContain('conversation_threads_organizationId_entityType_entityId_key');
    expect(sql.match(/ENABLE ROW LEVEL SECURITY/g)).toHaveLength(3);
    expect(sql.match(/FORCE ROW LEVEL SECURITY/g)).toHaveLength(3);
    expect(sql).toContain("current_setting('app.current_organization_id', true)");
    expect(sql).not.toContain('SECURITY DEFINER');
  });

  it('exposes every conversation event to the notification rule editor', () => {
    const rules = new NotificationRulesService({} as never, {} as never, {} as never);
    expect(rules.catalog().events).toEqual(expect.arrayContaining([
      'CONVERSATION.MESSAGE_CREATED',
      'CONVERSATION.QUESTION_CREATED',
      'CONVERSATION.REPLY_CREATED',
      'CONVERSATION.RESOLVED',
    ]));
  });

  it('accepts unique UUID mentions and rejects duplicate recipients', async () => {
    const valid = Object.assign(new CreateConversationMessageDto(), {
      body: 'لطفاً بررسی کنید',
      type: 'COMMENT',
      mentionedUserIds: [
        '05eb8df2-d20b-4d86-8dbf-9747af0eaa7f',
        'ef9f3a15-8fcb-45a4-b2fd-76e6c1ca7359',
      ],
    });
    expect(await validate(valid)).toHaveLength(0);

    valid.mentionedUserIds = [
      '05eb8df2-d20b-4d86-8dbf-9747af0eaa7f',
      '05eb8df2-d20b-4d86-8dbf-9747af0eaa7f',
    ];
    expect(await validate(valid)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ property: 'mentionedUserIds' }),
      ]),
    );
  });

  it('loads the newest message page and renders that page chronologically', async () => {
    const messages = [
      { id: 'newest', createdAt: new Date('2026-10-02T10:00:00Z'), body: 'new', deletedAt: null, author: {}, parentMessage: null },
      { id: 'older', createdAt: new Date('2026-10-02T09:00:00Z'), body: 'old', deletedAt: null, author: {}, parentMessage: null },
    ];
    const tx = {
      conversationThread: { findUnique: jest.fn().mockResolvedValue({ id: 'thread-1', status: 'OPEN', createdById: 'user-1', createdAt: new Date(), updatedAt: new Date(), participants: [] }) },
      conversationMessage: {
        findMany: jest.fn().mockResolvedValue(messages),
        count: jest.fn().mockResolvedValueOnce(150).mockResolvedValueOnce(0),
      },
    };
    const prisma = { withTenantTransaction: jest.fn((_tenant, callback) => callback(tx)) };
    const access = { assertReadable: jest.fn().mockResolvedValue({}) };
    const conversations = new ConversationsService(prisma as never, access as never, {} as never, {} as never, {} as never, {} as never);
    const scopedUser = tenantUser({ userId: 'user-1', email: 'u@example.com', role: 'REP' as never, organizationId: 'org-1' } as never);
    const result = await conversations.find(ConversationEntityType.COMPANY, 'company-1', { page: 1, limit: 100 }, scopedUser);
    expect(tx.conversationMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100 }));
    expect(result.messages.map((item) => item.id)).toEqual(['older', 'newest']);
    expect(result.meta).toMatchObject({ total: 150, hasNext: true });
  });

  it('returns only messages created or updated after the sync cursor', async () => {
    const since = new Date('2026-10-08T08:00:00.000Z');
    const message = {
      id: 'message-new',
      createdAt: new Date('2026-10-08T08:05:00.000Z'),
      updatedAt: new Date('2026-10-08T08:05:00.000Z'),
      body: 'پیام جدید',
      deletedAt: null,
      author: { id: 'user-2', fullName: 'کاربر' },
      parentMessage: null,
      references: [],
    };
    const tx = {
      conversationThread: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'thread-1',
          status: 'OPEN',
          createdById: 'user-1',
          createdAt: new Date('2026-10-01T08:00:00.000Z'),
          updatedAt: new Date('2026-10-08T08:05:00.000Z'),
          participants: [],
        }),
      },
      conversationMessage: {
        findMany: jest.fn().mockResolvedValue([message]),
        count: jest.fn().mockResolvedValue(3),
      },
    };
    const prisma = { withTenantTransaction: jest.fn((_tenant, callback) => callback(tx)) };
    const access = { assertReadable: jest.fn().mockResolvedValue({}) };
    const conversations = new ConversationsService(prisma as never, access as never, {} as never, {} as never, {} as never, {} as never);
    const scopedUser = tenantUser({ userId: 'user-1', email: 'u@example.com', role: 'REP' as never, organizationId: 'org-1' } as never);

    const result = await conversations.findChanges(
      ConversationEntityType.COLLABORATION_CHANNEL,
      'channel-1',
      { since: since.toISOString() },
      scopedUser,
    );

    expect(tx.conversationMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          threadId: 'thread-1',
          organizationId: 'org-1',
          OR: [{ createdAt: { gt: since } }, { updatedAt: { gt: since } }],
        }),
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(result).toMatchObject({
      thread: { id: 'thread-1', status: 'OPEN' },
      unreadCount: 3,
      syncedAt: expect.any(String),
      messages: [expect.objectContaining({ id: 'message-new', body: 'پیام جدید' })],
    });
  });

  it('scopes mention options to channel members when channelId is supplied', async () => {
    const tx = { user: { findMany: jest.fn().mockResolvedValue([]) } };
    const prisma = { withTenantTransaction: jest.fn((_tenant, callback) => callback(tx)) };
    const access = { assertReadable: jest.fn().mockResolvedValue({}) };
    const conversations = new ConversationsService(prisma as never, access as never, {} as never, {} as never, {} as never, {} as never);
    const scopedUser = tenantUser({ userId: 'user-1', email: 'u@example.com', role: 'REP' as never, organizationId: 'org-1' } as never);

    await conversations.findMentionOptions({ channelId: 'channel-1', search: 'مریم' }, scopedUser);

    expect(access.assertReadable).toHaveBeenCalledWith(
      ConversationEntityType.COLLABORATION_CHANNEL,
      'channel-1',
      scopedUser,
    );
    expect(tx.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          collaborationMemberships: { some: { channelId: 'channel-1' } },
        }),
      }),
    );
  });

  it('builds a company hub from direct, task and activity threads in batched queries', async () => {
    const tx = {
      company: { findFirst: jest.fn().mockResolvedValue({ id: 'company-1', legalName: 'شرکت', brandName: null }) },
      task: { findMany: jest.fn().mockResolvedValue([{ id: 'task-1', title: 'پیگیری پیشنهاد' }]) },
      activity: { findMany: jest.fn().mockResolvedValue([{ id: 'activity-1', type: 'CALL', notes: 'تماس تلفنی' }]) },
      conversationThread: { findMany: jest.fn().mockResolvedValue([
        { id: 'thread-company', entityType: 'COMPANY', entityId: 'company-1', status: 'OPEN', updatedAt: new Date(), participants: [], messages: [] },
        { id: 'thread-task', entityType: 'TASK', entityId: 'task-1', status: 'OPEN', updatedAt: new Date(), participants: [], messages: [] },
        { id: 'thread-activity', entityType: 'ACTIVITY', entityId: 'activity-1', status: 'OPEN', updatedAt: new Date(), participants: [], messages: [] },
      ]) },
      $queryRaw: jest.fn().mockResolvedValue([{ threadId: 'thread-task', unreadCount: 2 }]),
    };
    const prisma = { withTenantTransaction: jest.fn((_tenant, callback) => callback(tx)) };
    const access = { assertReadable: jest.fn().mockResolvedValue({}) };
    const conversations = new ConversationsService(prisma as never, access as never, {} as never, {} as never, {} as never, {} as never);
    const scopedUser = tenantUser({ userId: 'user-1', email: 'u@example.com', role: 'ADMIN' as never, organizationId: 'org-1' } as never);
    (scopedUser as any).tenantContext.permissions = ['task:view', 'activity:view', 'task:view-organization', 'activity:view-organization'];
    const result = await conversations.findCompanyHub('company-1', scopedUser);
    expect(result.threads).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityType: 'TASK', entityLabel: 'پیگیری پیشنهاد', unreadCount: 2 }),
      expect.objectContaining({ entityType: 'ACTIVITY', entityLabel: 'تماس تلفنی' }),
    ]));
    expect(result.counts).toMatchObject({ all: 3, company: 1, tasks: 1, activities: 1, unread: 2 });
    expect(tx.conversationThread.findMany).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  describe('nested replies', () => {
    const scopedUser = tenantUser({
      userId: 'user-1',
      email: 'u@example.com',
      role: 'REP' as never,
      organizationId: 'org-1',
    } as never);

    function setup(parent: { id: string; authorId: string | null; parentMessageId: string | null } | null) {
      const createdAt = new Date('2026-10-08T08:00:00Z');
      const tx = {
        conversationThread: {
          upsert: jest.fn().mockResolvedValue({ id: 'thread-1' }),
        },
        conversationMessage: {
          findFirst: jest.fn().mockResolvedValue(parent),
          create: jest.fn().mockImplementation(({ data }) => Promise.resolve({
            id: 'message-new',
            ...data,
            senderType: 'USER',
            botStatus: null,
            botResponseToId: null,
            editedAt: null,
            deletedAt: null,
            deletedById: null,
            createdAt,
            updatedAt: createdAt,
            author: { id: 'user-1', fullName: 'کاربر', avatarObjectKey: null },
            parentMessage: parent ? { id: parent.id, body: 'والد', type: ConversationMessageType.ANSWER, author: null } : null,
            references: [],
          })),
        },
        user: { findMany: jest.fn().mockResolvedValue([]) },
        conversationParticipant: { upsert: jest.fn().mockResolvedValue({}) },
      };
      const prisma = { withTenantTransaction: jest.fn((_tenant, callback) => callback(tx)) };
      const access = { assertReadable: jest.fn().mockResolvedValue({ responsibleUserIds: [], actionUrl: '/companies/company-1', label: 'شرکت' }) };
      const notifications = { publishDomainEvent: jest.fn().mockResolvedValue(undefined) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const conversations = new ConversationsService(prisma as never, access as never, notifications as never, audit as never, {} as never, {} as never);
      return { conversations, tx };
    }

    async function createReply(parent: { id: string; authorId: string | null; parentMessageId: string | null }) {
      const { conversations, tx } = setup(parent);
      const result = await conversations.createMessage(
        ConversationEntityType.COMPANY,
        'company-1',
        { body: 'پاسخ', type: ConversationMessageType.ANSWER, parentMessageId: parent.id },
        scopedUser,
      );
      return { result, tx };
    }

    it.each([
      ['root message', null],
      ['first-level reply', 'message-root'],
      ['second-level reply', 'message-level-1'],
    ])('allows replying to a %s and stores the immediate parent', async (_label, parentMessageId) => {
      const parent = { id: 'selected-parent', authorId: 'user-2', parentMessageId };
      const { result, tx } = await createReply(parent);

      expect(tx.conversationMessage.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ parentMessageId: 'selected-parent' }),
      }));
      expect(result).toEqual(expect.objectContaining({ parentMessageId: 'selected-parent' }));
    });

    it.each([
      ['missing'],
      ['deleted'],
      ['another thread'],
      ['another organization'],
    ])('rejects a %s parent message', async () => {
      const { conversations, tx } = setup(null);
      await expect(conversations.createMessage(
        ConversationEntityType.COMPANY,
        'company-1',
        { body: 'پاسخ', type: ConversationMessageType.ANSWER, parentMessageId: 'invalid-parent' },
        scopedUser,
      )).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.conversationMessage.findFirst).toHaveBeenCalledWith({
        where: {
          id: 'invalid-parent',
          threadId: 'thread-1',
          organizationId: 'org-1',
          deletedAt: null,
        },
        select: { id: true, authorId: true, parentMessageId: true },
      });
    });

    it('still rejects an ANSWER without a parent message', async () => {
      const { conversations } = setup(null);
      await expect(conversations.createMessage(
        ConversationEntityType.COMPANY,
        'company-1',
        { body: 'پاسخ', type: ConversationMessageType.ANSWER },
        scopedUser,
      )).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('message ownership', () => {
    const author = tenantUser({ userId: 'author-1', email: 'author@example.com', role: 'REP' as never, organizationId: 'org-1' } as never);
    const moderator = (role: 'ADMIN' | 'MANAGER') => tenantUser({ userId: 'moderator-1', email: 'moderator@example.com', role: role as never, organizationId: 'org-1' } as never);

    function setupMessage(overrides: Record<string, unknown> = {}) {
      const message = {
        id: 'message-1',
        organizationId: 'org-1',
        authorId: 'author-1',
        senderType: 'USER',
        botStatus: null,
        deletedAt: null,
        body: 'متن اصلی',
        thread: { id: 'thread-1', entityType: ConversationEntityType.COMPANY, entityId: 'company-1' },
        ...overrides,
      };
      const tx = {
        conversationMessage: {
          findFirst: jest.fn().mockResolvedValue(message),
          update: jest.fn().mockResolvedValue({
            ...message,
            body: 'متن ویرایش‌شده',
            editedAt: new Date(),
            author: null,
            parentMessage: null,
            references: [],
          }),
        },
      };
      const prisma = { withTenantTransaction: jest.fn((_tenant, callback) => callback(tx)) };
      const access = { assertReadable: jest.fn().mockResolvedValue({}) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const conversations = new ConversationsService(prisma as never, access as never, {} as never, audit as never, {} as never, {} as never);
      return { conversations, tx, audit };
    }

    it.each(['ADMIN', 'MANAGER'] as const)('forbids a %s from editing another user message', async (role) => {
      const { conversations, tx } = setupMessage();
      await expect(conversations.updateMessage('message-1', { body: 'ویرایش غیرمجاز' }, moderator(role))).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.conversationMessage.update).not.toHaveBeenCalled();
    });

    it.each(['ADMIN', 'MANAGER'] as const)('forbids a %s from deleting another user message', async (role) => {
      const { conversations, tx } = setupMessage();
      await expect(conversations.deleteMessage('message-1', moderator(role))).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.conversationMessage.update).not.toHaveBeenCalled();
    });

    it('allows the author to edit and delete their own message', async () => {
      const { conversations, tx, audit } = setupMessage();

      const edited = await conversations.updateMessage('message-1', { body: 'متن ویرایش‌شده' }, author);
      expect(edited.body).toBe('متن ویرایش‌شده');
      expect(tx.conversationMessage.update).toHaveBeenCalledWith({
        where: { id: 'message-1' },
        data: { body: 'متن ویرایش‌شده', editedAt: expect.any(Date) },
        include: expect.any(Object),
      });

      const deleted = await conversations.deleteMessage('message-1', author);
      expect(deleted).toEqual({ id: 'message-1', deletedAt: expect.any(Date) });
      expect(tx.conversationMessage.update).toHaveBeenLastCalledWith({
        where: { id: 'message-1' },
        data: { deletedAt: expect.any(Date), deletedById: 'author-1' },
      });
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'conversation.message_edited' }));
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'conversation.message_deleted' }));
    });
  });
});
