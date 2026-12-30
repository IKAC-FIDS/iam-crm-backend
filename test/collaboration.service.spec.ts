import { BadRequestException } from '@nestjs/common';
import { CollaborationService } from '../src/collaboration/collaboration.service';

const organizationId = '00000000-0000-4000-8000-000000000001';
const user = {
  userId: '00000000-0000-4000-8000-000000000002',
  role: 'ADMIN',
  tenantContext: {
    tenantId: organizationId,
    organizationId,
    userId: '00000000-0000-4000-8000-000000000002',
    membershipId: 'membership-1',
    tenantRole: 'ADMIN',
    permissions: ['collaboration:view'],
    platformAdmin: false,
    membershipStatus: 'active',
    resolutionSource: 'token-session',
  },
} as never;
const memberManager = {
  ...(user as any),
  tenantContext: {
    ...(user as any).tenantContext,
    permissions: ['collaboration:view', 'collaboration:member:manage'],
  },
} as never;

describe('CollaborationService', () => {
  it('adds unread, membership and latest-message previews to listed channels in batched queries', async () => {
    const latestMessage = {
      id: 'message-1',
      body: '  سلام\n  دنیا  ',
      createdAt: new Date('2026-10-08T08:30:00.000Z'),
      type: 'COMMENT',
      senderType: 'USER',
      author: { id: 'user-2', fullName: 'آتنا جانبازانی' },
    };
    const channel = {
      id: 'channel-1',
      name: 'عمومی',
      description: null,
      visibility: 'PUBLIC',
      members: [],
      _count: { members: 5 },
    };
    const tx = {
      collaborationTopic: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'topic-1', name: 'مناقصات', description: null, category: 'TENDER', channels: [channel] },
        ]),
      },
      conversationThread: {
        findMany: jest.fn().mockResolvedValue([
          { entityId: 'channel-1', messages: [latestMessage] },
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ channelId: 'channel-1', count: 2 }]),
    };
    const prisma = {
      withTenantTransaction: jest.fn((_scope, callback) => callback(tx)),
    };
    const service = new CollaborationService(prisma as never, {} as never, {} as never);

    const result = await service.listTopics(user);

    expect(tx.conversationThread.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId,
          entityType: 'COLLABORATION_CHANNEL',
          entityId: { in: ['channel-1'] },
        },
      }),
    );
    expect(result.totalUnreadCount).toBe(2);
    expect(result.data[0].channels[0]).toMatchObject({
      id: 'channel-1',
      currentUserRole: null,
      isMember: false,
      memberCount: 5,
      unreadCount: 2,
      lastMessage: {
        id: 'message-1',
        preview: 'سلام دنیا',
        createdAt: '2026-10-08T08:30:00.000Z',
        type: 'COMMENT',
        senderType: 'USER',
        author: { id: 'user-2', fullName: 'آتنا جانبازانی' },
      },
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('keeps getChannel read-only and reports public membership without mutating it', async () => {
    const access = {
      assertReadable: jest.fn().mockResolvedValue({
        id: 'channel-1',
        name: 'عمومی',
        description: null,
        visibility: 'PUBLIC',
        members: [],
        topic: { id: 'topic-1', name: 'مناقصه' },
      }),
    };
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      withTenantTransaction: jest.fn((_scope, callback) =>
        callback({ collaborationChannelMember: { findMany } }),
      ),
    };
    const service = new CollaborationService(prisma as never, access as never, {} as never);
    const joinSpy = jest.spyOn(service, 'joinPublicChannel');

    const result = await service.getChannel('channel-1', user);

    expect(joinSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      id: 'channel-1',
      currentUserRole: 'MEMBER',
      isMember: false,
      memberCount: 0,
    });
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('joins a public channel only through the explicit join operation', async () => {
    const access = {
      assertReadable: jest.fn().mockResolvedValue({
        id: 'channel-1',
        visibility: 'PUBLIC',
        members: [],
      }),
    };
    const upsert = jest.fn().mockResolvedValue({
      channelId: 'channel-1',
      userId: 'user-1',
      role: 'MEMBER',
    });
    const prisma = {
      withTenantTransaction: jest.fn((_scope, callback) =>
        callback({ collaborationChannelMember: { upsert } }),
      ),
    };
    const service = new CollaborationService(prisma as never, access as never, {} as never);

    await service.joinPublicChannel('channel-1', user);

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { channelId_userId: { channelId: 'channel-1', userId: '00000000-0000-4000-8000-000000000002' } },
        create: expect.objectContaining({ channelId: 'channel-1', role: 'MEMBER' }),
      }),
    );
  });

  it('aggregates today stats, category counts and a 24-hour activity series', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-27T12:34:00.000Z'));
    try {
      const channels = [
        { id: 'channel-1', name: 'عمومی', description: null, visibility: 'PUBLIC', topicId: 'topic-1', topic: { id: 'topic-1', name: 'مناقصه', description: null, category: 'TENDER' } },
        { id: 'channel-2', name: 'داخلی', description: null, visibility: 'PRIVATE', topicId: 'topic-2', topic: { id: 'topic-2', name: 'فنی', description: null, category: 'INTERNAL' } },
      ];
      const tx = {
        collaborationChannel: { findMany: jest.fn().mockResolvedValue(channels) },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ channelId: 'channel-1', count: 3 }])
          .mockResolvedValueOnce([{ channelId: 'channel-1', count: 1 }, { channelId: 'channel-2', count: 2 }])
          .mockResolvedValueOnce([{ hourStart: '2026-12-27T10:00:00.000Z', messageCount: 5, questionCount: 2, unansweredCount: 2 }]),
      };
      const prisma = { withTenantTransaction: jest.fn((_scope, callback) => callback(tx)) };
      const service = new CollaborationService(prisma as never, {} as never, {} as never);

      const result = await service.overview(user);

      expect(result.today).toEqual({
        topicCount: 2,
        channelCount: 2,
        unreadCount: 3,
        unreadChannelCount: 1,
        openQuestionCount: 3,
        attentionCount: 4,
      });
      expect(result.categories).toEqual([
        { category: 'TENDER', topicCount: 1, channelCount: 1, unreadCount: 3, openQuestionCount: 1 },
        { category: 'INTERNAL', topicCount: 1, channelCount: 1, unreadCount: 0, openQuestionCount: 2 },
        { category: 'TECHNICAL', topicCount: 0, channelCount: 0, unreadCount: 0, openQuestionCount: 0 },
      ]);
      expect(tx.collaborationChannel.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          topic: expect.objectContaining({ category: { in: ['TENDER', 'INTERNAL'] } }),
        }),
      }));
      expect(result.activity24h).toHaveLength(24);
      expect(result.activity24h.find((bucket) => bucket.hourStart === '2026-12-27T10:00:00.000Z')).toEqual({
        hourStart: '2026-12-27T10:00:00.000Z',
        messageCount: 5,
        questionCount: 2,
        unansweredCount: 2,
      });
      expect(result.peakUnanswered).toEqual({ hourStart: '2026-12-27T10:00:00.000Z', count: 2 });
    } finally {
      jest.useRealTimers();
    }
  });

  it('scopes the overview to the technical category when requested', async () => {
    const channel = { id: 'technical-channel', name: 'PQC', description: null, visibility: 'PUBLIC', topicId: 'topic-tech', topic: { id: 'topic-tech', name: 'PQC', description: null, category: 'TECHNICAL' } };
    const tx = {
      collaborationChannel: { findMany: jest.fn().mockResolvedValue([channel]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const prisma = { withTenantTransaction: jest.fn((_scope, callback) => callback(tx)) };
    const service = new CollaborationService(prisma as never, {} as never, {} as never);

    const result = await service.overview(user, 'TECHNICAL');

    expect(tx.collaborationChannel.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        topic: expect.objectContaining({ category: 'TECHNICAL' }),
      }),
    }));
    expect(result.today).toMatchObject({ topicCount: 1, channelCount: 1 });
    expect(result.categories).toContainEqual({
      category: 'TECHNICAL',
      topicCount: 1,
      channelCount: 1,
      unreadCount: 0,
      openQuestionCount: 0,
    });
  });

  it('returns unanswered questions and unread channels as prioritized attention items', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-27T12:34:00.000Z'));
    try {
      const channel = { id: 'channel-1', name: 'فنی و اسناد', description: null, visibility: 'PUBLIC', topicId: 'topic-1', topic: { id: 'topic-1', name: 'مناقصه آتیه', description: null, category: 'TENDER' } };
      const tx = {
        collaborationChannel: { findMany: jest.fn().mockResolvedValue([channel]) },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ channelId: 'channel-1', count: 3 }])
          .mockResolvedValueOnce([{ channelId: 'channel-1', count: 1 }]),
        conversationMessage: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'question-1', body: 'مهلت تحویل تجهیزات ۲۵ آذر است؟', createdAt: new Date('2026-12-27T09:00:00.000Z'), author: { id: 'user-2', fullName: 'مریم صادقی' }, thread: { entityId: 'channel-1' } },
          ]),
        },
        conversationThread: {
          findMany: jest.fn().mockResolvedValue([
            { entityId: 'channel-1', messages: [{ id: 'message-1', body: 'پیام آخر', createdAt: new Date('2026-12-27T11:00:00.000Z'), type: 'COMMENT', senderType: 'USER', author: { id: 'user-3', fullName: 'علی رحیمی' } }] },
          ]),
        },
      };
      const prisma = { withTenantTransaction: jest.fn((_scope, callback) => callback(tx)) };
      const service = new CollaborationService(prisma as never, {} as never, {} as never);

      const result = await service.attention(user, { limit: 10 });

      expect(result.totals).toEqual({ total: 2, unansweredQuestions: 1, unreadChannels: 1 });
      expect(result.items).toEqual([
        expect.objectContaining({
          id: 'question:question-1',
          kind: 'UNANSWERED_QUESTION',
          channelId: 'channel-1',
          topicName: 'مناقصه آتیه',
          waitingMinutes: 214,
          unreadCount: 3,
        }),
        expect.objectContaining({
          id: 'channel:channel-1',
          kind: 'UNREAD_CHANNEL',
          unreadCount: 3,
          lastMessage: expect.objectContaining({ id: 'message-1', preview: 'پیام آخر' }),
        }),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('summarizes members, messages, unread questions and artifact facets for a channel', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-27T12:34:00.000Z'));
    try {
      const access = { assertReadable: jest.fn().mockResolvedValue({ id: 'channel-1' }) };
      const members = [
        { userId: 'user-1', role: 'OWNER', user: { id: 'user-1', fullName: 'سارا موسوی', email: 's@example.com', avatarObjectKey: null, team: 'Sales', lastSeenAt: new Date('2026-12-27T12:33:00.000Z'), isActive: true } },
        { userId: 'user-2', role: 'MEMBER', user: { id: 'user-2', fullName: 'علی رحیمی', email: 'a@example.com', avatarObjectKey: 'a.png', team: 'Sales', lastSeenAt: new Date('2026-12-27T11:00:00.000Z'), isActive: true } },
      ];
      const tx = {
        collaborationChannelMember: { findMany: jest.fn().mockResolvedValue(members) },
        conversationThread: { findUnique: jest.fn().mockResolvedValue({ id: 'thread-1' }) },
        conversationMessage: { count: jest.fn().mockResolvedValueOnce(10).mockResolvedValueOnce(1) },
        fileAttachment: { count: jest.fn().mockResolvedValueOnce(6).mockResolvedValueOnce(2).mockResolvedValueOnce(1) },
        $queryRaw: jest.fn().mockResolvedValueOnce([{ channelId: 'channel-1', count: 2 }]),
      };
      const prisma = { withTenantTransaction: jest.fn((_scope, callback) => callback(tx)) };
      const service = new CollaborationService(prisma as never, access as never, {} as never);

      const result = await service.channelSummary('channel-1', user);

      expect(result).toMatchObject({
        channelId: 'channel-1',
        memberCount: 2,
        onlineCount: 1,
        awayCount: 0,
        messageCount: 10,
        unreadCount: 2,
        openQuestionCount: 1,
        artifactCounts: { total: 6, image: 2, document: 3, link: 1 },
        membersPreview: [
          expect.objectContaining({ userId: 'user-1', role: 'OWNER', presence: 'ONLINE' }),
          expect.objectContaining({ userId: 'user-2', presence: 'OFFLINE' }),
        ],
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('bulk-adds only new active members and skips existing ones', async () => {
    const access = { assertReadable: jest.fn().mockResolvedValue({ id: 'channel-1' }) };
    const findManyMembers = jest.fn().mockResolvedValue([{ userId: 'user-3' }]);
    const createMany = jest.fn().mockResolvedValue({ count: 2 });
    const userCount = jest.fn().mockResolvedValue(2);
    const audit = { recordTenantEvent: jest.fn().mockResolvedValue(undefined) };
    const prisma = {
      withTenantTransaction: jest.fn((_scope, callback) => callback({
        user: { count: userCount },
        collaborationChannelMember: { findMany: findManyMembers, createMany },
      })),
    };
    const service = new CollaborationService(prisma as never, access as never, audit as never);

    const result = await service.addMembers('channel-1', { userIds: ['user-2', 'user-3'], role: 'MEMBER' } as never, memberManager);

    expect(result).toEqual({ channelId: 'channel-1', addedUserIds: ['user-2'], skippedUserIds: ['user-3'] });
    expect(createMany).toHaveBeenCalledWith({ data: [{ channelId: 'channel-1', userId: 'user-2', role: 'MEMBER', addedById: '00000000-0000-4000-8000-000000000002' }] });
    expect(audit.recordTenantEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'collaboration.members_added' }));
  });

  it('prevents demoting the last channel owner', async () => {
    const access = { assertReadable: jest.fn().mockResolvedValue({ id: 'channel-1' }) };
    const tx = {
      collaborationChannelMember: {
        findUnique: jest.fn().mockResolvedValue({ userId: 'user-1', role: 'OWNER' }),
        count: jest.fn().mockResolvedValue(1),
        update: jest.fn(),
      },
    };
    const prisma = { withTenantTransaction: jest.fn((_scope, callback) => callback(tx)) };
    const service = new CollaborationService(prisma as never, access as never, {} as never);

    await expect(
      service.updateMemberRole('channel-1', 'user-1', { role: 'ADMIN' } as never, memberManager),
    ).rejects.toThrow(BadRequestException);
    expect(tx.collaborationChannelMember.update).not.toHaveBeenCalled();
  });
});
