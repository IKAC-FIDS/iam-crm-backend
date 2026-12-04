CREATE TABLE "customer_request_messages" (
 "id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, "companyId" TEXT NOT NULL, "requestId" TEXT NOT NULL,
 "position" BIGSERIAL UNIQUE NOT NULL, "authorId" TEXT NOT NULL, "membershipId" TEXT,
 "principalType" TEXT NOT NULL CHECK ("principalType" IN ('INTERNAL','CUSTOMER')),
 "authorName" TEXT NOT NULL, "visibility" TEXT NOT NULL CHECK ("visibility" IN ('CUSTOMER_VISIBLE','INTERNAL_ONLY')),
 "body" TEXT NOT NULL, "kind" TEXT NOT NULL DEFAULT 'MESSAGE', "clientRequestId" TEXT NOT NULL,
 "statusHistoryId" TEXT UNIQUE, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("requestId","organizationId","companyId") REFERENCES "customer_requests"("id","organizationId","companyId") ON DELETE CASCADE,
 UNIQUE ("requestId","authorId","clientRequestId")
);
CREATE INDEX "customer_request_messages_scope_idx" ON "customer_request_messages"("organizationId","companyId","requestId","visibility","position");
CREATE TABLE "customer_request_message_files" (
 "id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, "companyId" TEXT NOT NULL, "requestId" TEXT NOT NULL,
 "messageId" TEXT, "authorId" TEXT NOT NULL, "membershipId" TEXT, "principalType" TEXT NOT NULL,
 "name" TEXT NOT NULL, "mimeType" TEXT NOT NULL, "sizeBytes" INTEGER NOT NULL,
 "objectKey" TEXT NOT NULL, "storagePath" TEXT, "bucket" TEXT, "expiresAt" TIMESTAMP(3) NOT NULL,
 "deletedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("requestId","organizationId","companyId") REFERENCES "customer_requests"("id","organizationId","companyId") ON DELETE CASCADE,
 FOREIGN KEY ("messageId") REFERENCES "customer_request_messages"("id") ON DELETE RESTRICT
);
CREATE INDEX "customer_request_message_files_request_idx" ON "customer_request_message_files"("organizationId","companyId","requestId","messageId");
CREATE INDEX "customer_request_message_files_expiry_idx" ON "customer_request_message_files"("expiresAt","messageId");
CREATE TABLE "customer_request_reads" (
 "id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, "companyId" TEXT NOT NULL, "requestId" TEXT NOT NULL,
 "membershipId" TEXT NOT NULL, "position" BIGINT NOT NULL DEFAULT 0, "updatedAt" TIMESTAMP(3) NOT NULL,
 FOREIGN KEY ("requestId","organizationId","companyId") REFERENCES "customer_requests"("id","organizationId","companyId") ON DELETE CASCADE,
 UNIQUE ("requestId","membershipId")
);
CREATE TABLE "customer_request_notifications" (
 "id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, "companyId" TEXT NOT NULL, "requestId" TEXT NOT NULL,
 "membershipId" TEXT NOT NULL, "eventKey" TEXT NOT NULL, "kind" TEXT NOT NULL,
 "readAt" TIMESTAMP(3), "emailState" TEXT NOT NULL DEFAULT 'PENDING', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("requestId","organizationId","companyId") REFERENCES "customer_requests"("id","organizationId","companyId") ON DELETE CASCADE,
 UNIQUE ("membershipId","eventKey")
);
CREATE INDEX "customer_request_notifications_member_idx" ON "customer_request_notifications"("organizationId","companyId","membershipId","readAt","createdAt");
