/** A waiting response is not an admitted run: no model call or run reservation exists. */
export const QUALITY_ADMISSION_WAIT_MS=15_000;
export const QUALITY_ADMISSION_MAX_WAIT_MS=30_000;
export type QualityAdmissionWaiting={status:"waiting";inputSha256:string;retryAfterMs:number};
