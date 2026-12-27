"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ACTIVITY_TYPE_LABELS = exports.ActivityType = void 0;
var ActivityType;
(function (ActivityType) {
    ActivityType["CALL"] = "CALL";
    ActivityType["EMAIL"] = "EMAIL";
    ActivityType["LINKEDIN_MESSAGE"] = "LINKEDIN_MESSAGE";
    ActivityType["LINKEDIN_ENGAGEMENT"] = "LINKEDIN_ENGAGEMENT";
    ActivityType["MEETING"] = "MEETING";
    ActivityType["NOTE"] = "NOTE";
    ActivityType["STAGE_CHANGE"] = "STAGE_CHANGE";
})(ActivityType || (exports.ActivityType = ActivityType = {}));
exports.ACTIVITY_TYPE_LABELS = {
    [ActivityType.CALL]: 'تماس',
    [ActivityType.EMAIL]: 'ایمیل',
    [ActivityType.LINKEDIN_MESSAGE]: 'پیام لینکدین',
    [ActivityType.LINKEDIN_ENGAGEMENT]: 'تعامل لینکدین',
    [ActivityType.MEETING]: 'جلسه',
    [ActivityType.NOTE]: 'یادداشت',
    [ActivityType.STAGE_CHANGE]: 'تغییر مرحله',
};
//# sourceMappingURL=activity-type.js.map