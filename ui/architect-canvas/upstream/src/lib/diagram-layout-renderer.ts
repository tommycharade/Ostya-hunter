import { canonicalLayoutJson, checkScene, LayoutFailure, layoutBox, layoutNumber, layoutPoint } from "../../shared/diagram-layout.ts";
import type { LayoutBox, LayoutObstacle, LayoutPoint, LayoutScene, LayoutSegment, LayoutVariant } from "../../shared/diagram-layout.ts";
import { layoutEdgeId } from "../../shared/diagram-layout-identity.ts";
import type { LayoutIdentity } from "../../shared/diagram-layout-identity.ts";
import { nearestLayoutSide, pathPoints } from "../../shared/diagram-layout-geometry.ts";
import { measureDiagramClarity } from "./diagram-clarity.ts";
import type { RenderedDiagram } from "./mermaid-renderer.ts";

type Matrix = [number, number, number, number, number, number];
type Positioned = { parentFromScene: Matrix };
export type LayoutArtwork = {
  scene: LayoutScene;
  nodes: Record<string, Positioned>;
  paths: Record<string, Positioned>;
  captions: Record<string, Positioned>;
};

const prefix = "ostya-layout ";
const value = (matrix: DOMMatrixReadOnly): Matrix => [matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f];
const matrixAttribute = (m: Matrix) => "matrix("+m.join(" ")+")";
const size = (b: LayoutBox) => b.width*b.height;
const contains = (a:LayoutBox,b:LayoutBox) => b.x>=a.x-1&&b.y>=a.y-1&&b.x+b.width<=a.x+a.width+1&&b.y+b.height<=a.y+a.height+1;
const minPart = (items: LayoutBox[]) => ({
  x:Math.min(...items.map(b=>b.x)),y:Math.min(...items.map(b=>b.y)),
});
function union(a:LayoutBox,b:LayoutBox) {
  const {x,y}=minPart([a,b]);
  return layoutBox({x,y,width:Math.max(a.x+a.width,b.x+b.width)-x,height:Math.max(a.y+a.height,b.y+b.height)-y});
}

export function mermaidLayoutManifest(source:string): {identity:LayoutIdentity;variant:LayoutVariant}|undefined {
  const metadata=source.split("\n").find(line=>line.startsWith("%% "+prefix));
  const direction=/^flowchart (LR|TB)\b/m.exec(source)?.[1] as LayoutVariant["direction"]|undefined;
  if (!metadata || !direction) return;
  const identity=JSON.parse(metadata.slice(prefix.length+3)) as LayoutIdentity;
  return {identity,variant:{rendererId:identity.edges.some(e=>e.key.startsWith("sample:"))?"sample":"mermaid",
    rendererVersion:1,direction,spacing:source.includes("nodeSpacing: 70")?"spacious":"compact"}};
}

function svgPath(path: string, convert: (x:number,y:number)=>LayoutPoint): LayoutSegment[] {
  const tokens=path.match(/[a-df-zA-DF-Z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/g)??[];
  const out:LayoutSegment[]=[];
  let x=0,y=0,i=0,command="";
  let previousControl:LayoutPoint|undefined, previousType="";
  const reflected=(type:string)=>previousType===type&&previousControl ? {x:2*x-previousControl.x,y:2*y-previousControl.y} : {x,y};
  const number=()=>{
    const n=Number(tokens[i++]);
    if (!Number.isFinite(n)) throw Error("Invalid path number.");
    return n;
  };
  while (i<tokens.length) {
    if (/^[a-z]$/i.test(tokens[i])) command=tokens[i++];
    const relative=command===command.toLowerCase();
    const point=()=>({x:number()+(relative?x:0),y:number()+(relative?y:0)});
    const map=(p:LayoutPoint)=>convert(p.x,p.y);
    const type=command.toUpperCase();
    if (type==="M"||type==="L"||type==="H"||type==="V") {
      const end=type==="H"?{x:number()+(relative?x:0),y}:type==="V"?{x,y:number()+(relative?y:0)}:point();
      out.push({type:type==="M"?"M":"L",end:map(end)});
      ({x,y}=end);
      if (type==="M") command=relative?"l":"L";
      previousControl=undefined;previousType="";
    } else if (type==="Q"||type==="T") {
      const control=type==="Q"?point():reflected("Q");
      const end=point();
      out.push({type:"Q",control:map(control),end:map(end)});
      ({x,y}=end);
      previousControl=control;previousType="Q";
    } else if (type==="C"||type==="S") {
      const first=type==="C"?point():reflected("C");
      const second=point(),end=point();
      out.push({type:"C",first:map(first),second:map(second),end:map(end)});
      ({x,y}=end);
      previousControl=second;previousType="C";
    } else throw Error("This connector uses unsupported path geometry.");
  }
  return out;
}
export function geometryPath(path:readonly LayoutSegment[]) {
  const pair=(p:LayoutPoint)=>p.x+","+p.y;
  return path.map(s=>s.type+(s.type==="Q"?pair(s.control)+" ":s.type==="C"?pair(s.first)+" "+pair(s.second)+" ":"")+pair(s.end)).join(" ");
}

export function withLayoutArtwork(diagram:RenderedDiagram, identity:LayoutIdentity, variant:LayoutVariant,
  frameHierarchy?:Readonly<Record<string,string|null>>):RenderedDiagram {
  const parsed=new DOMParser().parseFromString(diagram.svg,"image/svg+xml");
  const root=document.importNode(parsed.documentElement,true) as unknown as SVGSVGElement;
  const mount=document.createElement("div");
  mount.style.cssText="position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none";
  mount.setAttribute("aria-hidden","true");
  root.setAttribute("width",String(diagram.width));
  root.setAttribute("height",String(diagram.height));
  root.style.removeProperty("max-width");
  mount.append(root);
  document.body.append(mount);
  try {
    const view=root.viewBox.baseVal;
    const rootCTM=root.getCTM();
    if (!rootCTM) return diagram;
    const rootToScene=new DOMMatrix().translate(-view.x,-view.y).multiply(rootCTM.inverse());
    const transform=(el:SVGGraphicsElement)=>rootToScene.multiply(el.getCTM()!);
    const positioned=(el:SVGGraphicsElement):Positioned=>({
      parentFromScene:value(transform(el.parentElement as unknown as SVGGraphicsElement).inverse()),
    });
    function box(el:SVGGraphicsElement) {
      const b=el.getBBox();
      if (!(b.width>.01&&b.height>.01)) return;
      const m=transform(el);
      const points=[[b.x,b.y],[b.x+b.width,b.y],[b.x,b.y+b.height],[b.x+b.width,b.y+b.height]]
        .map(([x,y])=>new DOMPoint(x,y).matrixTransform(m));
      const x=Math.min(...points.map(p=>p.x)),y=Math.min(...points.map(p=>p.y));
      return layoutBox({x,y,width:Math.max(...points.map(p=>p.x))-x,height:Math.max(...points.map(p=>p.y))-y});
    }
    const aws=variant.rendererId==="aws-topology";
    const frames:LayoutScene["frames"]=[];
    const frameArt=new Map<string,SVGGraphicsElement>();
    const obstacles:LayoutObstacle[]=[];
    for (const el of root.querySelectorAll<SVGGraphicsElement>("g.cluster")) {
      const id=el.dataset.boundaryId||(el.id.startsWith(root.id+"-")?el.id.slice(root.id.length+1):el.id);
      const outline=el.querySelector<SVGGraphicsElement>(":scope > rect, :scope > path");
      const border=outline && box(outline);
      if (!id || !border) continue;
      const synthetic=aws&&["cloud","actors","origins","flow","compute","shared","workflow"].includes(el.dataset.boundaryKind??"");
      const key="frame:"+(synthetic?"synthetic:":"")+id;
      frameArt.set(key,el);
      const margin=2;
      frames.push({key,parent:frameHierarchy?.[key]??null,interior:layoutBox({
        x:border.x+margin,y:border.y+margin,width:Math.max(1,border.width-2*margin),height:Math.max(1,border.height-2*margin),
      })});
      let i=0;
      for (const title of el.querySelectorAll<SVGGraphicsElement>(":scope > text, :scope > image, :scope > .cluster-label")) {
        const b=box(title);
        if (b) {
          const heading=key+":heading:"+i++;
          title.setAttribute("data-layout-obstacle",heading);
          obstacles.push({key:heading,bounds:b,text:title.textContent?.trim().slice(0,240)||undefined});
        }
      }
    }
    const frameKeys=new Set(frames.map(f=>f.key));
    for (const f of frames) {
      if (f.parent&&!frameKeys.has(f.parent)) f.parent=null;
      if (!f.parent&&!aws&&!frameHierarchy) {
        f.parent=frames.filter(g=>g!==f && size(g.interior)>size(f.interior) && contains(g.interior,f.interior))
          .sort((a,b)=>size(a.interior)-size(b.interior))[0]?.key??null;
      }
    }
    let synthetic=0;
    for (const el of root.querySelectorAll<SVGGraphicsElement>("g.cluster > text")) {
      if (el.parentElement?.querySelector(":scope > rect")) continue;
      const b=box(el);
      if (b) {
        const key="heading:"+synthetic++;
        el.setAttribute("data-layout-obstacle",key);
        obstacles.push({key,bounds:b,text:el.textContent?.trim().slice(0,240)||undefined});
      }
    }
    const art:LayoutArtwork={scene:{schemaVersion:1,variant,width:layoutNumber(diagram.width),height:layoutNumber(diagram.height),nodes:[],frames,obstacles,edges:[]},
      nodes:{},paths:{},captions:{}};
    const elements=[...root.querySelectorAll<SVGGElement>("g[data-topology-node], g.node, g.image-shape")];
    const nodeMap=new Map<string,LayoutScene["nodes"][number]>();
    for (const item of identity.nodes) {
      // Match an exact compiler-generated identifier. A numeric Mermaid
      // suffix disambiguates DOM ids only and never becomes a saved key.
      const token=(variant.rendererId==="mermaid"?"n_":"")+item.key;
      const element=elements.find(el=>el.dataset.topologyNode===item.key||el.dataset.id===token||
        (el.id===token||new RegExp("(?:^|-)flowchart-"+token+"-\\d+$").test(el.id)))
        ?? (item.fixed?frameArt.get("frame:"+item.key):undefined);
      if (!element) continue;
      const ink=element.querySelector<SVGGraphicsElement>(":scope > image, :scope > .basic:not(g), :scope > rect, :scope > path, :scope > polygon");
      const whole=box(element);
      const outline=ink&&box(ink)||whole;
      if (!outline||!whole) continue;
      const fallback=frames.filter(f=>f.key!=="frame:"+item.key&&contains(f.interior,outline)).sort((a,b)=>size(a.interior)-size(b.interior))[0];
      const named=item.frame&&frames.find(f=>f.key===item.frame&&contains(f.interior,outline));
      const parent=(named||(item.fixed?fallback:undefined))?.key??null;
      const n:LayoutScene["nodes"][number]={key:item.key,title:item.title.slice(0,240),parent,outline,hit:union(whole,outline),
        fixed:Boolean(item.fixed||element.dataset.nodeLayout==="attachment"||item.frame&&!named)};
      nodeMap.set(item.key,n);
      art.scene.nodes.push(n);
      element.setAttribute("data-layout-node",item.key);
      (ink??element).setAttribute("data-layout-outline",item.key);
      art.nodes[item.key]=positioned(element);
      const labels=[...element.querySelectorAll<SVGGraphicsElement>(":scope > text, :scope > g.label, :scope > .label-container")];
      const annotations=labels.map(box).filter((b):b is LayoutBox=>!!b&&b.y>=outline.y+outline.height-1&&
        b.x<outline.x+outline.width&&b.x+b.width>outline.x);
      if (annotations.length && !n.fixed) n.attachment={bottom:layoutPoint({
        x:outline.x+outline.width/2,y:Math.max(...annotations.map(b=>b.y+b.height)),
      })};
      for (const [i,label] of labels.entries()) {
        const b=box(label);
        if (!b || contains(outline,b)) continue;
        const key="label:"+item.key+":"+(i===0?"title":i);
        label.setAttribute("data-layout-obstacle",key);
        obstacles.push({key,node:item.key,bounds:b,text:label.textContent?.trim().slice(0,240)||undefined});
      }
    }
    const routeElements=[...root.querySelectorAll<SVGPathElement>("path.flowchart-link")];
    const aliases=new Map<string,string>();
    for (const e of identity.edges) {
      const id=aws?"edge-"+e.key.slice(1):layoutEdgeId(e.key);
      const path=routeElements.find(p=>p.id===id||p.dataset.id===id);
      const from=nodeMap.get(e.from),to=nodeMap.get(e.to);
      if (!path||!from||!to) continue;
      const m=transform(path);
      let segments:LayoutSegment[];
      try { segments=svgPath(path.getAttribute("d")??"",(x,y)=>layoutPoint(new DOMPoint(x,y).matrixTransform(m))); }
      catch { continue; }
      if (segments.length<2||segments.length>193) continue;
      const first=segments[0].end,last=segments.at(-1)!.end;
      const invisible=getComputedStyle(path);
      if(invisible.stroke==="none"||Number(invisible.opacity)===0||parseFloat(invisible.strokeWidth)===0)continue;
      path.dataset.layoutEdge=e.key;
      path.dataset.from=e.from;
      path.dataset.to=e.to;
      path.dataset.id=id;
      aliases.set(id,e.key);
      art.paths[e.key]=positioned(path);
      art.scene.edges.push({...e,path:segments,
        source:{side:nearestLayoutSide(from.outline,first),point:first},target:{side:nearestLayoutSide(to.outline,last),point:last}});
    }
    for(const key of identity.fixedRoutes??[]){
      const path=routeElements.find(p=>p.dataset.id===layoutEdgeId(key));
      if(!path)continue;
      const m=transform(path);
      const segments=svgPath(path.getAttribute("d")??"",(x,y)=>layoutPoint(new DOMPoint(x,y).matrixTransform(m)));
      if(segments.length<2||segments.length>193)continue;
      path.dataset.layoutFixedRoute=key;
      (art.scene.fixedRoutes??=[]).push({key,path:segments});
    }
    for (const [i,label] of [...root.querySelectorAll<SVGGElement>("g.edgeLabel")].entries()) {
      const caption=label.querySelector<SVGGraphicsElement>("[data-caption-runs]")??label;
      const b=box(caption);
      const related=label.dataset.relatedEdges?.split(" ")??[
        label.dataset.id||label.querySelector("[data-id]")?.getAttribute("data-id")||"",
      ];
      const edges=related.flatMap(id=>aliases.has(id)?[aliases.get(id)!]:[]);
      if (!b) continue;
      const key="caption:"+i;
      const movableCaption=edges.length>0 && !label.hasAttribute("data-connection-key");
      caption.setAttribute("data-layout-obstacle",key);
      if (movableCaption) {
        label.dataset.layoutCaption=key;
        art.captions[key]=positioned(label);
      }
      obstacles.push({key,bounds:b,edges,movableCaption,text:label.textContent?.trim().slice(0,240)||undefined});
    }
    // The AWS connection key is protected as a whole panel.
    if (aws) {
      const title=[...root.querySelectorAll<SVGTextElement>(":scope > text")].find(t=>t.textContent==="Connection key");
      const bounds=title&&box(title);
      if (bounds) obstacles.push({key:"frame:connection_key",bounds:{x:20,y:bounds.y-12,width:diagram.width-40,height:diagram.height-bounds.y+10},text:"Connection key"});
    }
    if (art.scene.nodes.length!==identity.nodes.length) return diagram;
    checkScene(art.scene);
    const svg=new XMLSerializer().serializeToString(root);
    return {...diagram,svg,url:svgUrl(svg),layout:art};
  } catch {
    // An unfamiliar renderer stays inspectable with its normal image.
    return diagram;
  } finally { mount.remove(); }
}

const svgUrl=(svg:string)=>"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg);
const linear=(p:LayoutPoint,m:Matrix)=>({x:m[0]*p.x+m[2]*p.y,y:m[1]*p.x+m[3]*p.y});
const delta=(a:LayoutPoint,b:LayoutPoint)=>({x:a.x-b.x,y:a.y-b.y});
const moved=(p:LayoutPoint)=>Math.abs(p.x)>.003||Math.abs(p.y)>.003;
function moveArt(el:SVGElement,p:LayoutPoint,art:Positioned) {
  if (!moved(p)) return;
  const offset=linear(p,art.parentFromScene);
  el.setAttribute("transform",`translate(${offset.x} ${offset.y}) `+(el.getAttribute("transform")??""));
}

export function composeLayoutArtwork(rendered:RenderedDiagram, final:LayoutScene, basis?:LayoutScene):RenderedDiagram {
  const art=rendered.layout;
  if (!art || canonicalLayoutJson(art.scene.variant)!==canonicalLayoutJson(final.variant)) throw incompatible();
  const saved=basis??art.scene;
  const measured=new Map(art.scene.nodes.map(n=>[n.key,n]));
  const near=(a:LayoutBox,b:LayoutBox)=>Math.abs(a.width-b.width)<2&&Math.abs(a.height-b.height)<2;
  const sameKeys=(a:{key:string}[],b:{key:string}[])=>a.length===b.length&&a.every(x=>b.some(y=>x.key===y.key));
  const dx=Math.abs(saved.width-art.scene.width),dy=Math.abs(saved.height-art.scene.height);
  if (dx>4||dy>4||!sameKeys(saved.frames,art.scene.frames)||!sameKeys(saved.edges,art.scene.edges) ||
      saved.nodes.some(n=>!measured.has(n.key)||!near(n.outline,measured.get(n.key)!.outline)) ||
      saved.frames.some(f=>{const a=art.scene.frames.find(g=>g.key===f.key);return !a||!near(f.interior,a.interior)||moved({
        x:Math.max(0,Math.abs(f.interior.x-a.interior.x)-2),y:Math.max(0,Math.abs(f.interior.y-a.interior.y)-2)});}))
    throw incompatible();
  const parsed=new DOMParser().parseFromString(rendered.svg,"image/svg+xml");
  const root=parsed.documentElement;
  const nodes=new Map([...root.querySelectorAll<SVGElement>("[data-layout-node]")].map(el=>[el.dataset.layoutNode!,el]));
  const paths=new Map([...root.querySelectorAll<SVGPathElement>("[data-layout-edge]")].map(el=>[el.dataset.layoutEdge!,el]));
  const captions=new Map([...root.querySelectorAll<SVGGElement>("[data-layout-caption]")].map(el=>[el.dataset.layoutCaption!,el]));
  for (const n of final.nodes) {
    const element=nodes.get(n.key),initial=measured.get(n.key);
    if (!element||!initial) throw incompatible();
    const d=delta(n.outline,initial.outline);
    moveArt(element,d,art.nodes[n.key]);
  }
  const changedRoutes=new Set<string>();
  for (const edge of final.edges) {
    const element=paths.get(edge.key),initial=art.scene.edges.find(e=>e.key===edge.key);
    if (!element||!initial) throw incompatible();
    if (canonicalLayoutJson(edge.path)===canonicalLayoutJson(initial.path)) continue;
    changedRoutes.add(edge.key);
    // Replace the underlying connector and retain its original marker/style.
    const d=geometryPath(edge.path);
    element.setAttribute("d",d);
    element.setAttribute("transform",matrixAttribute(art.paths[edge.key].parentFromScene));
    element.removeAttribute("mask");
    const actual=svgPath(element.getAttribute("d")??"",(x,y)=>layoutPoint({x,y}));
    if (canonicalLayoutJson(actual)!==canonicalLayoutJson(edge.path)) throw incompatible();
  }
  for (const [key,element] of captions) {
    const previous=art.scene.obstacles.find(o=>o.key===key)!;
    const targets=final.obstacles.filter(o=>o.key===key||o.key.startsWith(key+":for:"));
    const copies=targets.map((_,i)=>i===0?element:element.cloneNode(true) as SVGGElement);
    for (const [i,o] of targets.entries()) {
      const copy=copies[i];
      if (i) {
        copy.removeAttribute("id");
        copy.querySelectorAll("[id]").forEach(el=>el.removeAttribute("id"));
        element.parentElement?.append(copy);
      }
      copy.dataset.layoutCaption=o.key;
      const caption=copy.querySelector("[data-caption-runs]")??copy;
      caption.setAttribute("data-layout-obstacle",o.key);
      const ids=o.edges?.flatMap(key=>[paths.get(key)?.dataset.id].filter(Boolean))??[];
      if (ids.length) copy.setAttribute("data-related-edges",ids.join(" "));
      const offset=delta(o.bounds,previous.bounds);
      // The automatic leader points to a specific segment of the original path.
      // A manually relocated caption is already laid out against its new path.
      if (moved(offset)||o.edges?.some(edge=>changedRoutes.has(edge)))
        copy.querySelector("[data-caption-leader]")?.remove();
      moveArt(copy,offset,art.captions[key]);
    }
  }
  const svg=new XMLSerializer().serializeToString(root);
  const adjusted=final.edges.map(e=>({id:paths.get(e.key)!.dataset.id!,points:pathPoints(e.path)}));
  const data=final.obstacles.map(o=>({...o.bounds,edgeId:o.edges?.length===1?paths.get(o.edges[0])?.dataset.id:undefined}));
  const routeIds=new Set(adjusted.map(e=>e.id));
  return {...rendered,svg,url:svgUrl(svg),
    connections:[...(rendered.connections??[]).filter(c=>!routeIds.has(c.id)),...adjusted],
    services:final.nodes.filter(n=>rendered.services.some(s=>s.id===n.key)).map(n=>({id:n.key,...n.hit})),
    clarity:measureDiagramClarity(data,adjusted),
  };
}
const incompatible=()=>new LayoutFailure("staleBasis","The current renderer could not reproduce this layout. View Automatic layout or start a replacement.");

/** Check the browser's actual glyphs and connectors after composition. Do
 * not use this on pointer-move frames. A save or proposal runs the full check. */
export function verifyLayoutArtwork(diagram:RenderedDiagram,scene:LayoutScene) {
  const parsed=new DOMParser().parseFromString(diagram.svg,"image/svg+xml");
  const svg=document.importNode(parsed.documentElement,true) as unknown as SVGSVGElement;
  const mount=document.createElement("div");
  mount.style.cssText="position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none";
  mount.setAttribute("aria-hidden","true");
  mount.append(svg);
  document.body.append(mount);
  try {
    const origin=svg.viewBox.baseVal;
    const m=svg.getCTM();
    if(!m)throw incompatible();
    const normalize=new DOMMatrix().translate(-origin.x,-origin.y).multiply(m.inverse());
    const transform=(element:SVGGraphicsElement)=>{
      const matrix=element.getCTM();
      if(!matrix)throw incompatible();
      return normalize.multiply(matrix);
    };
    const lookup=(data:string)=>new Map([...svg.querySelectorAll<SVGGraphicsElement>("["+data+"]")]
      .map(el=>[el.getAttribute(data),el]));
    const outlines=lookup("data-layout-outline"), obstacles=lookup("data-layout-obstacle"), paths=lookup("data-layout-edge");
    const close=(a:number,b:number,tolerance=.05)=>Math.abs(a-b)<=tolerance;
    const checkBounds=(element:SVGGraphicsElement,expected:LayoutBox)=>{
      const b=element.getBBox(),matrix=transform(element);
      const corners=[new DOMPoint(b.x,b.y),new DOMPoint(b.x+b.width,b.y),
        new DOMPoint(b.x,b.y+b.height),new DOMPoint(b.x+b.width,b.y+b.height)].map(p=>p.matrixTransform(matrix));
      const x=Math.min(...corners.map(p=>p.x)),y=Math.min(...corners.map(p=>p.y));
      if(!close(x,expected.x,.75)||!close(y,expected.y,.75)||
        !close(Math.max(...corners.map(p=>p.x))-x,expected.width,.75)||
        !close(Math.max(...corners.map(p=>p.y))-y,expected.height,.75))throw incompatible();
    };
    for(const node of scene.nodes) {
      const el=outlines.get(node.key);
      if(!el)throw incompatible();
      checkBounds(el,node.outline);
    }
    for(const obstacle of scene.obstacles) {
      const el=obstacles.get(obstacle.key);
      if(el)checkBounds(el,obstacle.bounds);
      else if (obstacle.movableCaption || obstacle.node) throw incompatible();
    }
    const fixed=lookup("data-layout-fixed-route");
    for(const edge of [...scene.edges,...(scene.fixedRoutes??[])]) {
      const path=paths.get(edge.key)??fixed.get(edge.key);
      if(!path)throw incompatible();
      const matrix=transform(path);
      const measured=svgPath(path.getAttribute("d")??"",(x,y)=>layoutPoint(new DOMPoint(x,y).matrixTransform(matrix)));
      const actual=pathPoints(measured,4),expected=pathPoints(edge.path,4);
      if(actual.length!==expected.length||actual.some((p,i)=>!close(p.x,expected[i].x)||!close(p.y,expected[i].y)))throw incompatible();
      const marker=path.getAttribute("marker-end")?.match(/^url\(#(.+)\)$/)?.[1];
      if(marker&&!svg.querySelector("#"+CSS.escape(marker)))throw incompatible();
    }
  } finally {mount.remove();}
}
