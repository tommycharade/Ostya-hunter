import {z} from "zod";
import {resolveServiceIdentity,SERVICE_IDENTITY_VERSION} from "../service-identity.ts";
import type {ApprovedOutput} from "./types.ts";
export const HTTP_API_PERMISSIONS_VERSION="ostya-http-api-permissions-v1";
export const httpApiPermissionSchema=z.object({version:z.literal(HTTP_API_PERMISSIONS_VERSION),nodeId:z.string().min(1).max(80),routes:z.array(z.object({routeKey:z.string().min(3).max(400),scopes:z.array(z.string().min(1).max(200)).min(1).max(20)}).strict()).max(100),issues:z.array(z.string().max(400)).max(30)}).strict();
export type HttpApiPermission=z.infer<typeof httpApiPermissionSchema>;
const method="(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)",path="/[A-Za-z0-9_{}+*/~%.-]*";
const route=method+"\\s+"+path,token="[A-Za-z0-9_:/-]+(?:\\.[A-Za-z0-9_:/-]+)*";
const routeMatches=(text:string)=>[...text.matchAll(new RegExp("\\b("+method+")\\s+("+path+")","g"))].map(m=>m[1]+" "+m[2]);
const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x)])):v;
/** Bounded explicit route clauses only. No model, history, review questions,
 * assumptions or candidate output can invent a permission requirement. */
export function freezeHttpApiPermissions(output:ApprovedOutput):HttpApiPermission[]{
 const nodes=[...new Map(output.diagrams.flatMap(d=>d.nodes).map(n=>[n.id,n])).values()],result:HttpApiPermission[]=[];
 for(const n of nodes){
  const saved=output.serviceDefinitions?.services.filter(s=>s.nodeId===n.id),entry=saved?.length===1?saved[0]:undefined;
  const components=output.components.filter(c=>c.service.startsWith(n.id+": "+n.label+" - ")),legacy=components.length===1?components[0]:undefined;
  const subject=entry||{nodeId:n.id,label:n.label,role:legacy?.service.slice((n.id+": "+n.label+" - ").length)||"",description:legacy?.purpose||""};
  const identity=resolveServiceIdentity(subject,"AWS"),text=(subject.role+". "+subject.description).replace(/[`“”"]/g,"");
  if(["actor","external"].includes(identity.classification))continue;
  if(identity.serviceKey!=="api-gateway"&&!/\b(?:API Gateway|HTTP API)\b/i.test(n.label+" "+subject.role))continue;
  const bindings=new Map<string,string[]>(),issues:string[]=[];
  const grammar=new RegExp("("+route+"(?:\\s*(?:,\\s*(?:and\\s+)?|and\\s+)"+route+")*)\\s+(with|requires?(?:\\s+OAuth)?\\s+scopes?|=>|->|:)\\s+(?:OAuth\\s+)?(?:scopes?\\s*[=:]?\\s*)?("+token+"(?:\\s*(?:,\\s*(?!(?:plus|and|"+method+")\\b)|\\s+[Oo][Rr]\\s+)"+token+")*)","g");
  for(const m of text.matchAll(grammar)){
   const scopes=m[3].split(/\s*(?:,|\bor\b)\s*/i).filter(Boolean);
   const suffix=text.slice(m.index!+m[0].length);if(suffix&& !/^[\s,.;)]/.test(suffix))issues.push("A scope token has unsupported or ambiguous trailing characters; do not truncate it or infer a different permission name.");
   if(!/[.:/]/.test(m[3])&&!/\bscopes?\b/i.test(m[0])&&!/\broute (?:scopes|permissions)\b/i.test(text))continue;
   if(new RegExp("^\\s*(?:,\\s*)?(?:and|plus|or)\\s+(?!"+method+"\\s+/)","i").test(suffix))issues.push("Conjunctive scope requirements are ambiguous; HTTP API JWT routes allow any matching listed scope, not all scopes.");
   for(const key of routeMatches(m[1])){const set=[...new Set(scopes)].sort(),previous=bindings.get(key);if(previous&&JSON.stringify(previous)!==JSON.stringify(set))issues.push(`Conflicting scope sets for ${key}.`);bindings.set(key,set);}
  }
  if(!bindings.size&&!/\b(?:scopes?|authorization_scopes|authorizationScopes|route permissions)\b/i.test(text)&&!new RegExp(route+"\\s+(?:with\\s*\\[|=>|requires?\\s+scopes?)").test(text))continue;
  if(identity.classification!=="cloud-service"||identity.serviceKey!=="api-gateway"||output.serviceDefinitions&&(output.serviceDefinitions.version!==SERVICE_IDENTITY_VERSION||!entry||entry.label!==n.label))issues.push("The frozen service identity is missing, inconsistent or unsupported; approve an explicit API service definition.");
  if(!/\bHTTP API\b/i.test(n.label+" "+text))issues.push("Scope contracts currently require an explicit API Gateway HTTP API; REST/WebSocket scope semantics are not assessed.");
  if(/\b(?:all|both)\s+(?:of\s+)?(?:the\s+)?(?:following\s+)?(?:OAuth\s+)?scopes\b/i.test(text))issues.push("All-scopes semantics cannot be established by an HTTP API JWT authorizer's any-matching-scope list.");
  if(/\bscopes?\s+(?:(?:are|is)\s+)?(?:TBD|TODO|unknown|unspecified|decisions|to be (?:decided|defined|specified))\b/i.test(text)||[...bindings.values()].flat().some(s=>/^(?:TBD|TODO|unknown|unspecified)$/i.test(s)))issues.push("An unresolved scope placeholder is not an approved permission name.");
  const keys=[...new Set(routeMatches(text))];
  for(const key of keys)if(!bindings.has(key))issues.push(`Missing explicit route-to-scope binding for ${key}. Use e.g. GET /items with items.read.`);
  if(!keys.length||!bindings.size)issues.push("Scopes are mentioned without a complete method/path-to-scope contract; clarify the saved API service definition.");
  result.push({version:HTTP_API_PERMISSIONS_VERSION,nodeId:n.id,routes:[...bindings].sort(([a],[b])=>a.localeCompare(b)).map(([routeKey,scopes])=>({routeKey,scopes})),issues:[...new Set(issues)].slice(0,30)});
 }
 return result;
}
/** Historical approvals are interpreted without rewriting bytes. A new frozen
 * field must agree with its source; empty/forged fields cannot waive checks. */
export function approvedHttpApiPermissions(output:ApprovedOutput):HttpApiPermission[]{
 const derived=freezeHttpApiPermissions(output);
 if(output.httpApiPermissions===undefined)return derived;
 const parsed=z.array(httpApiPermissionSchema).max(20).safeParse(output.httpApiPermissions);
 if(!parsed.success||JSON.stringify(canonical(parsed.data))!==JSON.stringify(canonical(derived)))return [{version:HTTP_API_PERMISSIONS_VERSION,nodeId:"unresolved",routes:[],issues:["The frozen API permission contract does not match its saved service definitions; fresh approval is required."]}];
 return parsed.data;
}
