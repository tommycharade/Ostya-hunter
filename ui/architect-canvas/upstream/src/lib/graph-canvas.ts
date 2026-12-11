import {accountType,enterpriseReferenceNodeId} from '../../shared/enterprise.ts';
import type {EnterpriseContext} from '../../shared/enterprise.ts';
import { enterpriseLayoutLinkKey, layoutEdgeId, mermaidLayoutIdentity } from "../../shared/diagram-layout-identity.ts";
import type { ArchitectDesign } from "../../shared/architecture.ts";

// Labels are data, never executable Mermaid. Custom images are bounded PNG
// snapshots from the saved revision; URLs and SVG uploads never reach this compiler.
const quote = (value: string) => value.replace(/\s+/g, " ").replace(/["#&<>`|%\\[\]{}]/gu, c => `#${c.codePointAt(0)};`);
const label = (value: string) => {
  const lines = [""];
  for (const word of value.split(/\s+/)) {
    const last = lines.length - 1;
    if (lines[last] && lines[last].length + word.length > 28) lines.push(word);
    else lines[last] += (lines[last] ? " " : "") + word;
  }
  return lines.map(quote).join("<br/>");
};
export function compileCanvas(design: ArchitectDesign, resolveIcon: (key: string) => string | undefined, direction: "LR" | "TB", enterprise?:EnterpriseContext, editable=false) {
  const d = design.graph;
  const identity = editable ? mermaidLayoutIdentity(design,enterprise) : undefined;
  const compiledEdge = (e: typeof d.edges[number], index:number) =>
    `n_${e.from} ${identity ? layoutEdgeId(identity.edges[index].key)+"@" : ""}-->${e.label?`|"${quote(e.label)}"|`:''} n_${e.to}`;
  const finish = (lines:string[]) => [
    ...(identity ? ["%% ostya-layout "+JSON.stringify(identity)] : []), ...lines,
  ].join("\n");
  const customIcon = (id:string) => {
    const binding = design.customServiceBindings?.find(b=>b.nodeId===id);
    return binding && design.customServiceSnapshots?.find(s=>s.id===binding.serviceId)?.iconDataUrl;
  };
  const node = (n: typeof d.nodes[number]) => {
    const icon = customIcon(n.id) || (n.icon && resolveIcon(n.icon));
    return icon
      ? `n_${n.id}@{ img: "${icon}", label: "${label(n.label)}", pos: "b", h: 58, constraint: "on" }`
      : `n_${n.id}["${label(n.label)}"]`;
  };
  if(enterprise){
    const owned=enterprise.ownedAccountIds.map(id=>enterprise.accounts.find(a=>a.id===id)).filter(a=>!!a);
    const groups=(nodes:typeof d.nodes,prefix:string)=>[
      ...nodes.filter(n=>!n.group).map(node),
      ...d.groups.flatMap(g=>{const members=nodes.filter(n=>n.group===g.id);return members.length?[`subgraph ${prefix}_${g.id}["${quote(g.label)}"]`,...members.map(node),'end']:[];})
    ];
    const references=enterprise.dependencies;
    const providerGroups=new Map<string,typeof references>();
    for(const dependency of references){const accounts=dependency.publication?.providerAccounts||[];const id=accounts.map(a=>a.id).sort().join('_')||'unresolved';providerGroups.set(id,[...(providerGroups.get(id)||[]),dependency]);}
    return finish([`flowchart ${direction}`,
      ...groups(d.nodes.filter(n=>enterprise.placements[n.id]==='external'),'external'),
      ...owned.flatMap(account=>[`subgraph enterprise_account_${account.id.replaceAll('-','')}["${quote(account.name+' · '+accountType(account))}"]`,...groups(d.nodes.filter(n=>enterprise.placements[n.id]===account.id),'account_'+account.id.replaceAll('-','')),'end']),
      ...(d.nodes.some(n=>!enterprise.placements[n.id])?[`subgraph enterprise_unresolved["Account placement unresolved"]`,...groups(d.nodes.filter(n=>!enterprise.placements[n.id]),'unknown'),'end']:[]),
      ...[...providerGroups].flatMap(([id,dependencies])=>{const accounts=dependencies[0].publication?.providerAccounts||[];return [`subgraph enterprise_provider_${id.replaceAll('-','')}["${label(accounts.length?accounts.map(account=>account.name+' · '+accountType(account)).join('; '):'Shared provider unresolved')}"]`,...dependencies.map(dep=>`n_${enterpriseReferenceNodeId(dep.capabilityId)}["${label((dep.publication?.definition.name||enterprise.rules.find(r=>r.capabilityId===dep.capabilityId)?.name||'Expected capability')+' · '+(dep.adopted?'publication v'+dep.publication?.version:'Expected'))}"]`),'end'];}),
    ...d.edges.map(compiledEdge),
      ...references.flatMap(dep=>owned.map(account=>`n_${enterpriseReferenceNodeId(dep.capabilityId)} ${identity?layoutEdgeId(enterpriseLayoutLinkKey(dep.capabilityId,account.id))+"@":""}-. "design relationship" .-> enterprise_account_${account.id.replaceAll('-','')}`)),
      'classDef default fill:transparent,stroke:transparent,color:#343044',
      'classDef capability fill:#f0edf9,stroke:#8974db,color:#414b60',
      ...references.map(dep=>`class n_${enterpriseReferenceNodeId(dep.capabilityId)} capability`),
      '%% Shared relationships describe design intent, not verified access or connectivity.'
    ]);
  }
  return finish([
    `flowchart ${direction}`,
    ...d.nodes.filter(n => !n.group).map(node),
    ...d.groups.flatMap(g => [`subgraph group_${g.id}["${quote(g.label)}"]`, ...d.nodes.filter(n => n.group === g.id).map(node), "end"]),
    ...d.edges.map(compiledEdge),
    // Mermaid image shapes retain the default class. A filled default path
    // paints over the service label, so leave these intrinsic paths transparent.
    "classDef default fill:transparent,stroke:transparent,color:#343044",
    "classDef external fill:#f1f3f8,stroke:#d3d9e3,color:#4a556a,rx:18",
    ...d.nodes.filter(n => !n.icon && !customIcon(n.id)).map(n => `class n_${n.id} external`),
  ]);
}
