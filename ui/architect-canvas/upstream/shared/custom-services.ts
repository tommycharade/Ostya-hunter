import { z } from "zod";

// Persist only small raster images. No SVG, URL or executable markup is stored.
export const customIconSchema = z.string().max(16406).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/).refine(value => {
  try {
    const raw = atob(value.slice(22));
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    if (bytes.length < 45 || bytes.length > 12288 || [137,80,78,71,13,10,26,10].some((b,i)=>bytes[i]!==b)) return false;
    const view = new DataView(bytes.buffer);
    if (view.getUint32(8)!==13 || raw.slice(12,16)!=="IHDR") return false;
    const width=view.getUint32(16),height=view.getUint32(20);
    return width>0 && width<=128 && height>0 && height<=128 && raw.slice(-8,-4)==="IEND";
  } catch { return false; }
}, "Use a PNG icon up to 128 × 128 pixels and 12 KB.");
export const customServiceSchema = z.object({
  id:z.string().uuid(),name:z.string().trim().min(1,"Enter a service name.").max(80),
  description:z.string().trim().min(1,"Describe what this service does.").max(500),
  protocol:z.string().trim().max(100),endpoint:z.string().trim().max(240),authentication:z.string().trim().max(240),
  connectionNotes:z.string().trim().max(1200),iconDataUrl:customIconSchema,
  version:z.number().int().min(1),updatedAt:z.iso.datetime(),
}).strict();
export type CustomService = z.infer<typeof customServiceSchema>;
export const customServicesSchema=z.array(customServiceSchema).max(20,"Keep up to 20 custom services in this workspace.").superRefine((services,ctx)=>{
  if(new Set(services.map(s=>s.id)).size!==services.length)ctx.addIssue({code:"custom",message:"Custom service IDs must be unique."});
  if(new Set(services.map(s=>s.name.normalize("NFKC").toLocaleLowerCase())).size!==services.length)ctx.addIssue({code:"custom",message:"Give each custom service a different name."});
});
export const emptyCustomServices=():CustomService[]=>[];
export const validCustomServices=(value:unknown):value is CustomService[]=>customServicesSchema.safeParse(value).success;
export const customServiceBindingSchema=z.object({nodeId:z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),serviceId:z.string().uuid()}).strict();
export const customServiceBindingsSchema=z.array(customServiceBindingSchema).max(20);
export type CustomServiceBinding=z.infer<typeof customServiceBindingSchema>;
export function customServiceContext(s:CustomService){
  const {iconDataUrl:_icon,...context}=s;return context;
}
export function normalizeCustomServices(raw:CustomService[],previous:CustomService[],now=new Date().toISOString()):CustomService[]{
  return customServicesSchema.parse(raw).map(s=>{
    const old=previous.find(p=>p.id===s.id);
    const content=({version:_v,updatedAt:_t,...value}:CustomService)=>JSON.stringify(value);
    return old && content(old)===content(s) ? old : {...s,version:old ? old.version+1 : 1,updatedAt:now};
  });
}
