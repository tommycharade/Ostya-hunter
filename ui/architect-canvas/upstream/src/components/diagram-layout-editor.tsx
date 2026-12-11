import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dragLayoutSegment, editableHandles, pathPoints } from "../../shared/diagram-layout-geometry";
import { layoutPoint, sideSchema } from "../../shared/diagram-layout";
import type { LayoutEdge, LayoutOperation, LayoutPoint, LayoutScene, LayoutSide } from "../../shared/diagram-layout";
import { geometryPath } from "@/lib/diagram-layout-renderer";
import type { DiagramLayoutController } from "@/lib/use-diagram-layout";

const directions=["auto",...sideSchema.options] as const;
const title=(scene:LayoutScene,key:string)=>scene.nodes.find(node=>node.key===key)?.title??key;
const describe=(scene:LayoutScene,edge:LayoutEdge)=>title(scene,edge.from)+" → "+title(scene,edge.to)+(edge.label?" · "+edge.label:"");
const clamp=(v:string)=>Number(v);

export function LayoutActions({layout,ask}:{layout:DiagramLayoutController;ask?:()=>void}) {
  const [open,setOpen]=useState(false);
  const [obstacle,setObstacle]=useState("");
  const [side,setSide]=useState<LayoutSide>("bottom");
  const [clearance,setClearance]=useState("12");
  const [bend,setBend]=useState(0);
  const scene=layout.display.scene;
  const pick=layout.selection;
  const edge=pick?.type==="edge"&&scene?.edges.find(e=>e.key===pick.key);
  const node=pick?.type==="node"&&scene?.nodes.find(n=>n.key===pick.key);
  const override=edge?layout.edit?.value.overrides.edges.find(e=>e.edgeKey===edge.key):undefined;
  const points=edge?(override?.waypoints.length?override.waypoints:editableHandles(edge).slice(1,-1)):[];
  const selectedBend=points[Math.min(bend,points.length-1)];
  const allow=Boolean(layout.edit&&!layout.stale&&!layout.saving&&!layout.resetting&&!layout.preview);
  const addBend=()=>{
    if(!edge||!scene)return;
    const handles=editableHandles(edge);
    const pair=handles.slice(1).map((b,i)=>[handles[i],b]).sort(([a,b],[c,d])=>
      Math.abs(c.x-d.x)+Math.abs(c.y-d.y)-Math.abs(a.x-b.x)-Math.abs(a.y-b.y))[0];
    const [a,b]=pair;
    const mid=layoutPoint({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
    const at=points.findIndex(p=>handles.findIndex(h=>h.x===p.x&&h.y===p.y)>handles.indexOf(a));
    const index=at<0?points.length:at;
    const add=[...points.slice(0,index),mid,...points.slice(index)];
    if(layout.apply({op:"setWaypoints",edgeKey:edge.key,waypoints:add}))setBend(index);
  };
  const nudge=(event:KeyboardEvent<HTMLElement>,location:LayoutPoint,set:(p:LayoutPoint)=>void)=>{
    if(!allow||!["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(event.key))return;
    event.preventDefault();
    const n=event.shiftKey?10:1;
    set({x:location.x+(event.key==="ArrowRight"?n:event.key==="ArrowLeft"?-n:0),
      y:location.y+(event.key==="ArrowDown"?n:event.key==="ArrowUp"?-n:0)});
  };
  const moveBend=(p:LayoutPoint)=>{
    if(!edge||!selectedBend)return;
    const i=points.indexOf(selectedBend);
    layout.apply({op:"setWaypoints",edgeKey:edge.key,waypoints:points.map((point,index)=>index===i?p:point)});
  };
  const moveNode=(p:LayoutPoint)=>{if(node)layout.apply({op:"moveNode",nodeKey:node.key,anchor:p});};
  const disabled=layout.saving||layout.resetting||layout.stale||!!layout.preview;
  return <div className="layout-tools">
    {layout.loading&&<span className="layout-note" role="status">Loading saved layout…</span>}
    {!layout.edit&&<>
      <Button type="button" size="sm" variant="outline" onClick={()=>void layout.begin()} disabled={!layout.canEdit}>Edit layout</Button>
      {layout.current?.presentation.mode==="custom"&&<Button type="button" size="sm" variant="ghost" onClick={()=>layout.setAutomatic(!layout.automatic)}>
        {layout.automatic?"Saved layout":"Automatic layout"}
      </Button>}
      {layout.current&&layout.current.parentVersion>0&&layout.canEdit&&<Button type="button" variant="ghost" size="sm" disabled={layout.saving}
        onClick={()=>void layout.save(undefined,layout.current!.parentVersion)}>Restore previous layout</Button>}
      {layout.error&&<Button type="button" variant="ghost" size="sm" onClick={layout.reload}>Reload layout</Button>}
    </>}
    {layout.edit&&<>
      {!layout.preview&&<div className="layout-edit-bar">
        <span className="layout-mode-label">{layout.stale?"Earlier layout draft":layout.dirty?"Unsaved layout":"Editing layout"}</span>
        <Button size="sm" type="button" variant="ghost" disabled={disabled||!layout.edit.history.length} onClick={()=>layout.time("undo")}>Undo</Button>
        <Button size="sm" type="button" variant="ghost" disabled={disabled||!layout.edit.future.length} onClick={()=>layout.time("redo")}>Redo</Button>
        <Button type="button" size="sm" variant="ghost" disabled={disabled||!layout.dirty&&!layout.current}
          onClick={()=>void layout.reset()}>{layout.resetting?"Preparing automatic layout…":"Reset layout"}</Button>
        <Button type="button" size="sm" disabled={disabled||!layout.dirty}
          onClick={()=>void layout.save()}>{layout.saving?"Saving layout…":layout.failedSave?"Retry save":"Save layout"}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={layout.cancelEdit} disabled={layout.saving}>Cancel</Button>
      </div>}
      {layout.preview&&<div className="layout-edit-bar" role="group" aria-label="Layout proposal">
        <span className="layout-mode-label">Proposal preview</span>
        <span className="layout-note" role="status">{layout.preview.run.plan?.message}</span>
        <Button type="button" size="sm" disabled={layout.stale} onClick={()=>void layout.accept()}>Use changes</Button>
        <Button type="button" size="sm" variant="outline" onClick={layout.discard}>Discard</Button>
      </div>}
      {layout.planning&&<div className="layout-edit-bar">
        <span role="status">Planning layout…</span><Button size="sm" type="button" variant="ghost" onClick={layout.stop}>Stop layout request</Button>
      </div>}
      {scene&&!layout.preview&&<div className="layout-edit-bar">
        <label className="sr-only" htmlFor="layout-item">Diagram item</label>
        <select className="layout-select" id="layout-item" value={pick?pick.type+"/"+pick.key:""} onChange={event=>{
          const [type,key]=event.target.value.split("/");
          layout.select(key?{type:type==="edge"?"edge":"node",key}:null);
          setOpen(false);setBend(0);
        }}>
          <option value="">Select a service or connection</option>
          <optgroup label="Services">{scene.nodes.map(n=><option key={n.key} value={"node/"+n.key}>{n.title}</option>)}</optgroup>
          <optgroup label="Connections">{scene.edges.map(e=><option key={e.key} value={"edge/"+e.key}>{describe(scene,e)}</option>)}</optgroup>
        </select>
        {ask && <Button type="button" size="sm" variant="outline" disabled={!pick||layout.stale} onClick={ask}>Ask Ostya</Button>}
        {layout.failedSave&&<Button type="button" size="sm" variant="ghost" onClick={layout.reload}>Reload layout</Button>}
        {!!layout.crowded.length&&<div role="group" aria-label="Connections at this point" className="layout-picker">
          <span>Choose a connection</span>
          {layout.crowded.map(key=>scene.edges.find(e=>e.key===key)).filter((e):e is LayoutEdge=>Boolean(e)).map(e=>
            <Button key={e.key} size="sm" type="button" variant="outline" onClick={()=>layout.select({type:"edge",key:e.key})}>{describe(scene,e)}</Button>)}
        </div>}
      </div>}
      <div className="layout-item-options">
        {(edge||node)&&!layout.preview&&<details className="layout-item-detail">
          <summary>{layout.selectionText}</summary>
          {node&&<div className="layout-edit-bar">
            {node.fixed?<span className="layout-note">This item is fixed to its attachment or displayed boundary.</span>:<>
              <CoordinateInput label="Service X" value={node.outline.x} disabled={!allow} onMove={x=>moveNode({...node.outline,x})} />
              <CoordinateInput label="Service Y" value={node.outline.y} disabled={!allow} onMove={y=>moveNode({...node.outline,y})} />
              <Button type="button" size="sm" variant="outline" disabled={!allow} onKeyDown={e=>nudge(e,node.outline,moveNode)}>Nudge service with arrow keys</Button>
              <Button type="button" size="sm" variant="ghost" disabled={!allow} onClick={()=>layout.apply({op:"resetNode",nodeKey:node.key})}>Reset service</Button>
            </>}
          </div>}
          {edge&&scene&&<div className="layout-edit-bar">
            {(["source","destination"] as const).map(end=><label key={end} className="layout-inline-label">
              {end==="source"?"Start side":"End side"}
              <select className="layout-select" value={override?.[end]??"auto"} disabled={!allow||edge.fixed} onChange={e=>layout.apply({
                op:"setPorts",edgeKey:edge.key,source:override?.source??"auto",destination:override?.destination??"auto",
                [end]:e.target.value,
              } as LayoutOperation)}>
                {directions.map(value=><option key={value} value={value}>{value[0].toUpperCase()+value.slice(1)}</option>)}
              </select>
            </label>)}
            <Button type="button" size="sm" variant="outline" disabled={!allow||edge.fixed} onClick={addBend}>Add bend</Button>
            {selectedBend&&<>
              <label className="layout-inline-label">Bend<select className="layout-select" value={points.indexOf(selectedBend)} onChange={e=>setBend(Number(e.target.value))}>
                {points.map((_,i)=><option value={i} key={i}>{i+1}</option>)}
              </select></label>
              <CoordinateInput label="Bend X" value={selectedBend.x} disabled={!allow} onMove={x=>moveBend({...selectedBend,x})}/>
              <CoordinateInput label="Bend Y" value={selectedBend.y} disabled={!allow} onMove={y=>moveBend({...selectedBend,y})}/>
              <Button type="button" size="sm" variant="outline" disabled={!allow} onKeyDown={e=>nudge(e,selectedBend,moveBend)}>Nudge bend with arrow keys</Button>
              <Button type="button" size="sm" variant="ghost" disabled={!allow} onClick={()=>layout.apply({op:"setWaypoints",edgeKey:edge.key,waypoints:points.filter(p=>p!==selectedBend)})}>Remove bend</Button>
            </>}
            <Button type="button" size="sm" variant="outline" disabled={!allow||edge.fixed} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>Around…</Button>
            <Button type="button" size="sm" variant="ghost" disabled={!allow||edge.fixed} onClick={()=>layout.apply({op:"resetEdge",edgeKey:edge.key})}>Reset line</Button>
            {open&&<div className="layout-edit-bar" role="group" aria-label="Route around an item">
              <label className="layout-inline-label">Obstacle<select className="layout-select" value={obstacle} onChange={e=>setObstacle(e.target.value)}>
                <option value="">Choose an item</option>
                {scene.nodes.filter(n=>n.key!==edge.from&&n.key!==edge.to).map(n=><option key={n.key} value={n.key}>{n.title}</option>)}
                {scene.obstacles.filter(o=>o.text&&!o.edges?.includes(edge.key)&&o.node!==edge.from&&o.node!==edge.to)
                  .map(o=><option key={o.key} value={o.key}>{o.text?.slice(0,72)} · label</option>)}
              </select></label>
              <label className="layout-inline-label">Side<select className="layout-select" value={side} onChange={e=>setSide(e.target.value as LayoutSide)}>
                {sideSchema.options.map(v=><option key={v}>{v}</option>)}
              </select></label>
              <label className="layout-inline-label">Clearance<Input type="number" min={0} max={128} name="layout-clearance" autoComplete="off" value={clearance} className="layout-number" onChange={e=>setClearance(e.target.value)}/></label>
              <Button type="button" size="sm" disabled={!obstacle||!allow||!clearance} onClick={()=>layout.apply({
                op:"routeRelative",edgeKey:edge.key,obstacleKey:obstacle,side,clearance:clamp(clearance),
              })}>Route line</Button>
            </div>}
          </div>}
        </details>}
      </div>
    </>}
    {layout.reconnectVisible&&<Button size="sm" variant="outline" type="button" onClick={layout.reconnect}>Reconnect to layout request</Button>}
    {(layout.error||layout.stale||!layout.preview&&layout.message)&&<p className="layout-note" role={layout.error?"alert":"status"}>
      {layout.stale?"A newer revision or saved layout is available. This preview remains available for inspection.":layout.error||layout.message}
    </p>}
  </div>;
}

function CoordinateInput({label,value,disabled,onMove}:{label:string;value:number;disabled:boolean;onMove:(n:number)=>void}) {
  return <label className="layout-inline-label">{label}
    <Input key={value} type="number" step=".01" name={label.toLowerCase().replaceAll(" ","-")} autoComplete="off" defaultValue={value} disabled={disabled} className="layout-number"
      onBlur={e=>{const next=e.currentTarget.valueAsNumber;if(Number.isFinite(next)&&next!==value)onMove(next);}}
      onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();e.currentTarget.blur();}}}/>
  </label>;
}

function distanceToLine(p:LayoutPoint,a:LayoutPoint,b:LayoutPoint) {
  const dx=b.x-a.x,dy=b.y-a.y;
  const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
}
const closestLeg=(points:LayoutPoint[],p:LayoutPoint)=>points.slice(1).reduce((best,b,i)=>
  distanceToLine(p,points[i],b)<distanceToLine(p,points[best],points[best+1])?i:best,0);
type Gesture={pointer:number;start:LayoutPoint;move:(p:LayoutPoint)=>LayoutOperation;latest:LayoutPoint;frame:number;changed:boolean};
export function LayoutOverlay({layout}:{layout:DiagramLayoutController}) {
  const root=useRef<SVGSVGElement>(null);
  const current=useRef<Gesture|null>(null);
  const live=useRef(layout);
  useLayoutEffect(()=>{live.current=layout;});
  const scene=layout.display.scene;
  const focus=layout.preview?.input.selection??layout.selection;
  const blocked=layout.stale||layout.saving||layout.resetting||!!layout.preview;
  const map=(event:PointerEvent)=>{
    const matrix=root.current?.getScreenCTM();
    return matrix?layoutPoint(new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse())):null;
  };
  const end=(commit:boolean)=>{
    const gesture=current.current;
    if(!gesture)return;
    cancelAnimationFrame(gesture.frame);
    current.current=null;
    if(root.current?.hasPointerCapture(gesture.pointer))root.current.releasePointerCapture(gesture.pointer);
    if (commit&&gesture.changed) {
      try {live.current.apply(gesture.move(gesture.latest));}
      catch(e) {live.current.gestureError(e);}
    }
    else live.current.clearGesture();
  };
  useEffect(()=>{
    const handler=(event:globalThis.KeyboardEvent)=>{if(event.key==="Escape"&&current.current){event.preventDefault();event.stopPropagation();end(false);}};
    window.addEventListener("keydown",handler,true);
    return ()=>{window.removeEventListener("keydown",handler,true);end(false);};
  },[]);
  if(!scene||!layout.edit)return null;
  const begin=(event:PointerEvent,start:LayoutPoint,move:Gesture["move"])=>{
    if(blocked||event.button!==0)return;
    event.stopPropagation();
    event.preventDefault();
    root.current?.setPointerCapture(event.pointerId);
    current.current={pointer:event.pointerId,start,latest:start,move,frame:0,changed:false};
  };
  const edgeAt=(event:PointerEvent,edge:LayoutEdge)=>{
    if(blocked)return;
    event.stopPropagation();
    const p=map(event);
    if(!p)return;
    const zoom=root.current?.getScreenCTM()?.a??1;
    const tolerance=(event.pointerType==="touch"?20:10)/Math.max(.05,zoom);
    const edges=scene.edges.filter(e=>{
      const points=pathPoints(e.path,5);
      return points.slice(1).some((b,i)=>distanceToLine(p,points[i],b)<tolerance);
    });
    if(edges.length>1&&focus?.key!==edge.key){layout.selectCrowded(edges.map(e=>e.key));return;}
    layout.select({type:"edge",key:edge.key});
    if(edge.fixed)return;
    const leg=closestLeg(editableHandles(edge),p);
    begin(event,p,value=>dragLayoutSegment(edge,leg,value));
  };
  const selectedEdge=focus?.type==="edge"&&scene.edges.find(edge=>edge.key===focus.key);
  const pinned=selectedEdge?layout.edit.value.overrides.edges.find(e=>e.edgeKey===selectedEdge.key)?.waypoints:undefined;
  const bends=selectedEdge?(pinned?.length?pinned:editableHandles(selectedEdge).slice(1,-1)):[];
  return <svg ref={root} className="layout-overlay" viewBox={`0 0 ${scene.width} ${scene.height}`} preserveAspectRatio="none"
      aria-hidden="true" onPointerMove={event=>{
        const g=current.current,p=map(event);
        if(!g||!p||g.pointer!==event.pointerId)return;
        g.latest=p;g.changed ||= Math.hypot(p.x-g.start.x,p.y-g.start.y)>1;
        if(g.frame)return;
        g.frame=requestAnimationFrame(()=>{g.frame=0;if(current.current===g&&g.changed){
          try{live.current.apply(g.move(g.latest),true);}catch(e){live.current.gestureError(e);}
        }});
      }} onPointerUp={()=>end(true)} onPointerCancel={()=>end(false)} onLostPointerCapture={()=>end(false)}>
    {!blocked&&scene.edges.map(e=><path key={e.key} className="layout-edge-hit" data-layout-edge-hit={e.key} d={geometryPath(e.path)}
      vectorEffect="non-scaling-stroke" onPointerDown={event=>edgeAt(event,e)}/>)}
    {selectedEdge&&<path className="layout-selection" d={geometryPath(selectedEdge.path)} vectorEffect="non-scaling-stroke"/>}
    {!blocked&&scene.nodes.map(n=><rect key={n.key} className="layout-node-hit" data-layout-node-hit={n.key} {...n.hit}
      vectorEffect="non-scaling-stroke" data-selected={focus?.type==="node"&&focus.key===n.key}
      onPointerDown={event=>{
        event.stopPropagation();
        const p=map(event);if(!p)return;
        layout.select({type:"node",key:n.key});
        if(!n.fixed)begin(event,p,value=>({op:"moveNode",nodeKey:n.key,anchor:layoutPoint({x:n.outline.x+value.x-p.x,y:n.outline.y+value.y-p.y})}));
      }}/>)}
    {!blocked&&selectedEdge&&bends.map((p,i)=><g key={i} onPointerDown={event=>{
      const start=map(event);if(!start)return;
      begin(event,start,value=>({op:"setWaypoints",edgeKey:selectedEdge.key,waypoints:bends.map((q,j)=>i===j?value:q)}));
    }}><circle className="layout-handle-hit" cx={p.x} cy={p.y} r={6} vectorEffect="non-scaling-stroke"/>
      <circle className="layout-handle" cx={p.x} cy={p.y} r={5} vectorEffect="non-scaling-stroke"/></g>)}
  </svg>;
}
