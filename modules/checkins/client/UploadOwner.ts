import { drinkPhotoKeyPrefix } from "@/modules/media/domain/photoUploadConfig";

/** Tells whose namespace an uploaded check-in photo was stored in. */
export class UploadOwner {
  static owns(url: string, userId: string): boolean {
    return url.includes(`/${drinkPhotoKeyPrefix(userId)}/`);
  }
}
