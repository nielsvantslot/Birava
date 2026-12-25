/** A single notification-list item, ready to render. */
export class NotificationDTO {
  declare id: string;
  declare type: string;
  declare message: string;
  declare href: string;
  declare actorId: string | null;
  declare actorAvatarUrl: string | null;
  declare read: boolean;
  declare createdAt: string;
  /** CREW_INVITE only: the GroupInvite id (entryId repurposed), for accept/decline. */
  declare inviteId: string | null;
  /** CREW_INVITE only: where that invite stands. Null when it no longer exists (the crew was deleted). */
  declare inviteStatus: "PENDING" | "ACCEPTED" | "DECLINED" | null;
}
