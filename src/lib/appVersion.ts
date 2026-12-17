import { toPersianDigits } from "@/lib/shamsi";

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "9.0.0";

export const APP_VERSION_FA: string = toPersianDigits(APP_VERSION);
