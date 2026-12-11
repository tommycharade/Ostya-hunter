import {QUALITY_ADMISSION_WAIT_MS,QUALITY_ADMISSION_MAX_WAIT_MS} from "../../shared/quality-admission";
import type {QualityAdmissionWaiting} from "../../shared/quality-admission";
export function qualityDelay(ms:number,signal:AbortSignal){return new Promise<void>((resolve,reject)=>{const stop=()=>{clearTimeout(timer);signal.removeEventListener("abort",stop);reject(new DOMException("Aborted","AbortError"));};const timer=setTimeout(()=>{signal.removeEventListener("abort",stop);resolve();},ms);signal.addEventListener("abort",stop,{once:true});if(signal.aborted)stop();});}
/** Retry only an explicit, exact-binding waiting response, never arbitrary HTTP errors. */
export async function admitQuality<T extends {status:string}>(start:()=>Promise<T|QualityAdmissionWaiting>,expected:string,signal:AbortSignal,onWaiting:()=>void,wait=qualityDelay):Promise<T>{
 let deferred=0;
 for(;;){
  signal.throwIfAborted();const view=await start();signal.throwIfAborted();
  if(view.status!=="waiting")return view as T;
  const value=view as QualityAdmissionWaiting;
  if(value.inputSha256!==expected||!Number.isFinite(value.retryAfterMs)||value.retryAfterMs<QUALITY_ADMISSION_WAIT_MS||value.retryAfterMs>QUALITY_ADMISSION_MAX_WAIT_MS)throw new Error("The waiting assessment does not match this saved design and profile. Refresh the assessment.");
  onWaiting();const ms=Math.min(QUALITY_ADMISSION_MAX_WAIT_MS,value.retryAfterMs*(++deferred===1?1:2));await wait(ms,signal);
 }
}
