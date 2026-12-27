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
});
