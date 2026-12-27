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
exports.UpdateConversationStatusDto = exports.UpdateConversationMessageDto = exports.AskConversationBotDto = exports.ConversationReferenceDto = exports.CreateConversationMessageDto = exports.FindConversationReferenceOptionsDto = exports.FindConversationMentionOptionsDto = exports.FindConversationChangesDto = exports.FindConversationDto = void 0;
const openapi = require("@nestjs/swagger");
const client_1 = require("@prisma/client");
const class_validator_1 = require("class-validator");
const class_transformer_1 = require("class-transformer");
const pagination_dto_1 = require("../../common/dto/pagination.dto");
const api_date_string_validator_1 = require("../../common/validators/api-date-string.validator");
class FindConversationDto extends pagination_dto_1.PaginationDto {
    static _OPENAPI_METADATA_FACTORY() {
        return {};
    }
}
exports.FindConversationDto = FindConversationDto;
class FindConversationChangesDto {
    static _OPENAPI_METADATA_FACTORY() {
        return { since: { required: true, type: () => String } };
    }
}
exports.FindConversationChangesDto = FindConversationChangesDto;
__decorate([
    (0, api_date_string_validator_1.IsApiDateString)(),
    __metadata("design:type", String)
], FindConversationChangesDto.prototype, "since", void 0);
class FindConversationMentionOptionsDto {
    static _OPENAPI_METADATA_FACTORY() {
        return { search: { required: false, type: () => String, maxLength: 100 }, channelId: { required: false, type: () => String } };
    }
}
exports.FindConversationMentionOptionsDto = FindConversationMentionOptionsDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(100),
    __metadata("design:type", String)
], FindConversationMentionOptionsDto.prototype, "search", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsUUID)(),
    __metadata("design:type", String)
], FindConversationMentionOptionsDto.prototype, "channelId", void 0);
class FindConversationReferenceOptionsDto {
    static _OPENAPI_METADATA_FACTORY() {
        return { type: { required: true, type: () => Object }, search: { required: false, type: () => String, maxLength: 100 } };
    }
}
exports.FindConversationReferenceOptionsDto = FindConversationReferenceOptionsDto;
__decorate([
    (0, class_validator_1.IsEnum)(client_1.ConversationMessageReferenceType),
    __metadata("design:type", String)
], FindConversationReferenceOptionsDto.prototype, "type", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(100),
    __metadata("design:type", String)
], FindConversationReferenceOptionsDto.prototype, "search", void 0);
class CreateConversationMessageDto {
    constructor() {
        this.type = client_1.ConversationMessageType.COMMENT;
    }
    static _OPENAPI_METADATA_FACTORY() {
        return { body: { required: true, type: () => String, maxLength: 4000 }, type: { required: true, type: () => Object, default: client_1.ConversationMessageType.COMMENT }, parentMessageId: { required: false, type: () => String }, mentionedUserIds: { required: false, type: () => [String] }, references: { required: false, type: () => [require("./conversation.dto").ConversationReferenceDto] }, attachmentIds: { required: false, type: () => [String] } };
    }
}
exports.CreateConversationMessageDto = CreateConversationMessageDto;
__decorate([
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(4000),
    __metadata("design:type", String)
], CreateConversationMessageDto.prototype, "body", void 0);
__decorate([
    (0, class_validator_1.IsEnum)(client_1.ConversationMessageType),
    __metadata("design:type", String)
], CreateConversationMessageDto.prototype, "type", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsUUID)(),
    __metadata("design:type", String)
], CreateConversationMessageDto.prototype, "parentMessageId", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayUnique)(),
    (0, class_validator_1.ArrayMaxSize)(20),
    (0, class_validator_1.IsUUID)('4', { each: true }),
    __metadata("design:type", Array)
], CreateConversationMessageDto.prototype, "mentionedUserIds", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(20),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => ConversationReferenceDto),
    __metadata("design:type", Array)
], CreateConversationMessageDto.prototype, "references", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayUnique)(),
    (0, class_validator_1.ArrayMaxSize)(10),
    (0, class_validator_1.IsUUID)('4', { each: true }),
    __metadata("design:type", Array)
], CreateConversationMessageDto.prototype, "attachmentIds", void 0);
class ConversationReferenceDto {
    static _OPENAPI_METADATA_FACTORY() {
        return { type: { required: true, type: () => Object }, id: { required: true, type: () => String } };
    }
}
exports.ConversationReferenceDto = ConversationReferenceDto;
__decorate([
    (0, class_validator_1.IsEnum)(client_1.ConversationMessageReferenceType),
    __metadata("design:type", String)
], ConversationReferenceDto.prototype, "type", void 0);
__decorate([
    (0, class_validator_1.IsUUID)(),
    __metadata("design:type", String)
], ConversationReferenceDto.prototype, "id", void 0);
class AskConversationBotDto extends CreateConversationMessageDto {
    static _OPENAPI_METADATA_FACTORY() {
        return { requestId: { required: true, type: () => String } };
    }
}
exports.AskConversationBotDto = AskConversationBotDto;
__decorate([
    (0, class_validator_1.IsUUID)('4'),
    __metadata("design:type", String)
], AskConversationBotDto.prototype, "requestId", void 0);
class UpdateConversationMessageDto {
    static _OPENAPI_METADATA_FACTORY() {
        return { body: { required: true, type: () => String, minLength: 1, maxLength: 4000 }, references: { required: false, type: () => [require("./conversation.dto").ConversationReferenceDto] } };
    }
}
exports.UpdateConversationMessageDto = UpdateConversationMessageDto;
__decorate([
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MinLength)(1),
    (0, class_validator_1.MaxLength)(4000),
    __metadata("design:type", String)
], UpdateConversationMessageDto.prototype, "body", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(20),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => ConversationReferenceDto),
    __metadata("design:type", Array)
], UpdateConversationMessageDto.prototype, "references", void 0);
class UpdateConversationStatusDto {
    static _OPENAPI_METADATA_FACTORY() {
        return { status: { required: true, type: () => Object } };
    }
}
exports.UpdateConversationStatusDto = UpdateConversationStatusDto;
__decorate([
    (0, class_validator_1.IsEnum)(client_1.ConversationThreadStatus),
    __metadata("design:type", String)
], UpdateConversationStatusDto.prototype, "status", void 0);
//# sourceMappingURL=conversation.dto.js.map