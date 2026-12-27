// Stable built-in codes used by system events and legacy report metrics.
// Manual activity types are configured in the activity-types lookup group.
export enum ActivityType {
  CALL = 'CALL',
  EMAIL = 'EMAIL',
  LINKEDIN_MESSAGE = 'LINKEDIN_MESSAGE',
  LINKEDIN_ENGAGEMENT = 'LINKEDIN_ENGAGEMENT',
  MEETING = 'MEETING',
  NOTE = 'NOTE',
  STAGE_CHANGE = 'STAGE_CHANGE',
}

// Built-in labels used when the activity-types lookup group has no override.
export const ACTIVITY_TYPE_LABELS: Record<ActivityType, string> = {
  [ActivityType.CALL]: 'تماس',
  [ActivityType.EMAIL]: 'ایمیل',
  [ActivityType.LINKEDIN_MESSAGE]: 'پیام لینکدین',
  [ActivityType.LINKEDIN_ENGAGEMENT]: 'تعامل لینکدین',
  [ActivityType.MEETING]: 'جلسه',
  [ActivityType.NOTE]: 'یادداشت',
  [ActivityType.STAGE_CHANGE]: 'تغییر مرحله',
};
