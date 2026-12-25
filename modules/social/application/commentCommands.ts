import { db } from "@/lib/db";
import { CommentMapper } from "@/lib/mappers";
import { PrismaErrors } from "@/lib/PrismaErrors";
import { CreateCommentResultDTO, DeleteCommentResultDTO } from "@/lib/dtos";
import { queueNotifications } from "@/modules/notifications/server/notify";
import { AUTHOR_SELECT } from "@/modules/identity/server/authorSelect";

const MAX_COMMENT_LENGTH = 500;

export async function createComment(
  userId: string,
  sessionId: string,
  body: string
): Promise<CreateCommentResultDTO> {
  const trimmed = body.trim();
  if (!trimmed) return { error: "Comment can't be empty" };
  if (trimmed.length > MAX_COMMENT_LENGTH) return { error: "Comment is too long" };

  let row;
  try {
    row = await db.comment.create({
      data: { sessionId, userId, body: trimmed },
      include: { user: AUTHOR_SELECT },
    });
  } catch (error) {
    if (PrismaErrors.isMissingReference(error)) return { error: "Session not found" };
    throw error;
  }

  const session = await db.drinkSession.findUnique({ where: { id: sessionId }, select: { userId: true } });
  if (session) {
    queueNotifications([
      {
        userId: session.userId,
        type: "COMMENT",
        actorId: userId,
        actorUsername: row.user.username,
        actorAvatarUrl: row.user.avatarUrl,
        entryId: sessionId,
      },
    ]);
  }

  return { comment: CommentMapper.toDTO(row) };
}

export async function deleteComment(
  userId: string,
  commentId: string
): Promise<DeleteCommentResultDTO> {
  const existing = await db.comment.findUnique({ where: { id: commentId } });
  if (!existing || existing.userId !== userId) {
    return { error: "Comment not found" };
  }

  await db.comment.delete({ where: { id: commentId } });
  return {};
}
