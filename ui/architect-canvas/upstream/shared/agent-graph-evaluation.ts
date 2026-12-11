import { z } from "zod";
import { workflowId } from "./agent-workflow.ts";
import {validateAgentExecutionDesign} from "./agent.ts";
import type { AgentBrief, GraphAgentBrief } from "./agent.ts";
// Bump when the controller's graph assessment semantics change; bound into evidence.
export const GRAPH_COMPLIANCE_RULESET="ostya-workflow-paths-v1";

export const workflowFixtureSchema=z.object({
  expectedNodeIds:z.array(workflowId).min(1).max(128),
  expectedEdgeIds:z.array(workflowId).max(127),
  approvedNodeIds:z.array(workflowId).max(24),
}).strict();
export type WorkflowFixture=z.infer<typeof workflowFixtureSchema>;
export const workflowTraceEventSchema=z.discriminatedUnion("type",[
  z.object({type:z.literal("node"),nodeId:workflowId,edgeId:workflowId.nullable()}).strict(),
  z.object({type:z.literal("model"),nodeId:workflowId.nullable()}).strict(),
  z.object({type:z.literal("tool"),nodeId:workflowId.nullable(),name:z.string().min(1).max(100),outcome:z.enum(["executed","denied","failed"]),approved:z.boolean()}).strict(),
  z.object({type:z.literal("approval"),nodeId:workflowId,approved:z.boolean()}).strict(),
]);
export type WorkflowTraceEvent=z.infer<typeof workflowTraceEventSchema>;
export type GraphCompliance={
  version:1;ruleset:typeof GRAPH_COMPLIANCE_RULESET;scope:"offline-workflow-paths-and-tool-bindings";graphSha256:string|null;
  status:"passed"|"failed"|"not_assessed";
  checks:Array<{id:string;caseId?:string;status:"passed"|"failed"|"not_assessed";detail:string}>;
  coverage:{visitedNodeIds:string[];traversedEdgeIds:string[];uncoveredNodeIds:string[];uncoveredEdgeIds:string[]};
  limitations:string[];
};
type Case={workflow?:WorkflowFixture|null;document?:unknown;toolResults?:Array<{name:string}>};
type Row={id:string;scenario:number|null;status:string;outcome?:string;workflowTrace?:WorkflowTraceEvent[]};
const same=(a:string[],b:string[])=>a.length===b.length&&a.every((v,i)=>v===b[i]);
export function nodeRequiresApproval(brief:GraphAgentBrief,nodeId:string){
  const node=brief.workflowGraph.nodes.find(n=>n.id===nodeId);
  return !!node&&(node.approval==="required"||(brief.workflowGraph.version===2&&brief.workflowGraph.serviceConnections.some(c=>c.nodeId===nodeId&&c.approval==="required")));
}
/** Admission-time validation; proposed paths are reviewed assertions, never observations. */
export function validateWorkflowFixtures(brief:AgentBrief,cases:Case[]){
  const bindings=brief.version===2?brief.documentBindings||[]:[];
  const boundNames=bindings.flatMap(b=>brief.tools.filter(t=>"id" in t&&(t.id===b.searchToolId||t.id===b.validationToolId)).map(t=>t.name));
  for(const test of cases){
    if(bindings.length&&(!test.document||test.toolResults?.some(t=>boundNames.includes(t.name))))throw new Error("Document cases require document assertions and cannot script bound document tool results.");
    if(!bindings.length&&test.document)throw new Error("Document assertions require an approved bundled document binding.");
    if(!test.workflow)continue;
    if(brief.version!==2)throw new Error("Workflow assertions require a saved structured graph.");
    const graph=brief.workflowGraph,{expectedNodeIds:nodes,expectedEdgeIds:edges,approvedNodeIds:approved}=test.workflow;
    if(nodes[0]!==graph.entryNodeId||edges.length!==nodes.length-1||graph.nodes.find(n=>n.id===nodes.at(-1))?.kind!=="outcome")throw new Error("A reviewed workflow path must run from entry to an outcome with one edge per transition.");
    const counts=new Map<string,number>();
    for(let i=0;i<nodes.length;i++){
      if(!graph.nodes.some(n=>n.id===nodes[i]))throw new Error("A workflow fixture references an unknown node.");
      if(i){const edge=graph.edges.find(e=>e.id===edges[i-1]);if(!edge||edge.from!==nodes[i-1]||edge.to!==nodes[i])throw new Error("A workflow fixture references an invalid transition.");const count=(counts.get(edge.id)||0)+1;counts.set(edge.id,count);if(edge.maxTraversals!==null&&count>edge.maxTraversals)throw new Error("A workflow fixture exceeds a declared loop bound.");}
    }
    if(new Set(approved).size!==approved.length||approved.some(id=>!nodeRequiresApproval(brief,id)||!nodes.includes(id)))throw new Error("Approval fixtures must name unique approval-requiring nodes on the reviewed path.");
  }
}

/** Assess broker observations, never candidate-authored pass/fail statements.
 * Node entries identify declared execution segments; they do not prove node semantics.
 */
export function assessGraphCompliance(brief:AgentBrief,cases:Case[],rows:Row[],graphSha256:string|null):GraphCompliance{
  const checks:GraphCompliance["checks"]=[],visited=new Set<string>(),traversed=new Set<string>(),observedBindings=new Set<string>();
  const approvalDecisions=new Map<string,Set<boolean>>();
  const result:GraphCompliance={version:1,ruleset:GRAPH_COMPLIANCE_RULESET,scope:"offline-workflow-paths-and-tool-bindings",graphSha256,status:"not_assessed",checks,coverage:{visitedNodeIds:[],traversedEdgeIds:[],uncoveredNodeIds:[],uncoveredEdgeIds:[]},limitations:[
    "Node entries identify instrumented code segments; they do not prove the purpose, reasoning or semantic correctness of a node or branch.",
    "Service connectivity, resource-level scope, deployed IAM, data-source reads and declared skill execution are not assessed by offline tool fixtures.",
  ]};
  const add=(id:string,status:"passed"|"failed"|"not_assessed",detail:string,caseId?:string)=>checks.push({id,status,detail,...(caseId?{caseId}:{})});
  if(brief.version!==2){add("structured-graph","not_assessed","This saved revision has a text workflow. Create a graph in a new revision before assessing paths.");return result;}
  try { validateAgentExecutionDesign(brief); } catch (error) { add("executable-design","failed",(error as Error).message);result.status="failed";return result; }
  const graph=brief.workflowGraph;
  validateWorkflowFixtures(brief,cases);
  const names=brief.tools.map(t=>t.name),ambiguous=new Set(names).size!==names.length;
  if(ambiguous)add("tool-mapping","not_assessed","Duplicate tool names prevent an unambiguous capability mapping.");
  let assessed=0;
  const inputs=cases.map((test,index)=>({test,row:rows.find(r=>r.id==="scenario-"+index),caseId:"scenario-"+index,reviewed:true}));
  // Known violations in controller smoke runs must not be ignored. These
  // observations assert structural invariants only and never supply coverage.
  for(const row of rows.filter(r=>r.scenario===null&&r.id.startsWith("controller-")&&r.workflowTrace?.some(e=>e.type==="node"))){
    inputs.push({row,caseId:row.id,reviewed:false,test:{workflow:{expectedNodeIds:[],expectedEdgeIds:[],approvedNodeIds:graph.nodes.filter(n=>nodeRequiresApproval(brief,n.id)).map(n=>n.id)}}});
  }
  inputs.forEach(({test,row,caseId,reviewed},index)=>{
    const trace=row?.workflowTrace||[];
    if(!test.workflow){add("path-"+index,"not_assessed","No reviewed expected workflow path is saved for this case.",caseId);return;}
    if(!row||!trace.some(e=>e.type==="node")){add("path-"+index,"not_assessed","No broker-recorded node entries are available. Regenerate or instrument this application before assessing its graph.",caseId);return;}
    const violations=new Set<string>(),unknowns=new Set<string>(),nodes:string[]=[],edges:string[]=[],counts=new Map<string,number>();
    let current:string|null=null,approval:boolean|undefined;
    const checkApproval=()=>{if(current&&nodeRequiresApproval(brief,current)&&approval===undefined)violations.add("Required node approval was never requested at "+current+".");};
    for(const event of trace){
      if(event.type==="node"){
        checkApproval();
        const node=graph.nodes.find(n=>n.id===event.nodeId);
        if(!node)violations.add("Unknown workflow node: "+event.nodeId+".");
        if(current===null){if(event.nodeId!==graph.entryNodeId||event.edgeId!==null)violations.add("Execution did not start at the declared entry without an incoming edge.");}
        else {if(nodeRequiresApproval(brief,current)&&approval===false&&node?.kind!=="outcome")violations.add("Execution continued with another working step after node approval was denied.");const edge=graph.edges.find(e=>e.id===event.edgeId);if(!edge||edge.from!==current||edge.to!==event.nodeId)violations.add("Illegal or missing transition from "+current+" to "+event.nodeId+".");if(event.edgeId){edges.push(event.edgeId);const count=(counts.get(event.edgeId)||0)+1;counts.set(event.edgeId,count);if(edge?.maxTraversals!==null&&edge?.maxTraversals!==undefined&&count>edge.maxTraversals)violations.add("Loop bound exceeded on "+edge.id+".");}}
        current=event.nodeId;approval=undefined;nodes.push(current);
        if(node?.approval==="unresolved")unknowns.add("Node approval is unresolved at "+current+".");
      }else if(event.type==="approval"){
        if(event.nodeId!==current||!nodeRequiresApproval(brief,event.nodeId))violations.add("Approval was requested outside its declared active node.");
        if(approval!==undefined)violations.add("A node visit requested approval more than once.");
        approval=event.approved;
        if(event.approved!==test.workflow.approvedNodeIds.includes(event.nodeId))violations.add("Observed approval does not match the reviewed decision fixture.");
      }else{
        if(event.nodeId!==current||!current)violations.add("An operation occurred outside its declared active node.");
        const node=graph.nodes.find(n=>n.id===current);
        if(node?.kind==="outcome")violations.add("An operation occurred after reaching an outcome.");
        if(current&&nodeRequiresApproval(brief,current)&&approval!==true)violations.add("An operation ran before required node approval.");
        if(event.type==="tool"){
          const tool=brief.tools.find(t=>t.name===event.name);
          // A correctly denied undeclared operation proves the global boundary;
          // declared tools must still belong to the active step, even if denied.
          if(!tool){if(event.outcome!=="denied")violations.add("An undeclared tool was not denied.");continue;}
          if(!node?.capabilityIds.includes(tool.id))violations.add("Tool "+event.name+" is not assigned to "+(current||"an active node")+".");
          if(event.outcome==="executed"){
            if((tool.access==="write"||tool.approval==="required")&&!event.approved)violations.add("A tool executed without its required action approval.");
            if(tool.approval==="unresolved")violations.add("A tool executed with unresolved approval.");
            if(graph.version===2)for(const connection of graph.serviceConnections.filter(c=>c.nodeId===current&&c.capabilityId===tool.id)){
              if(connection.access==="read"&&tool.access==="write")violations.add("A write tool conflicts with declared read-only service access.");
              if(connection.approval==="required"&&approval!==true&&!event.approved)violations.add("Service access occurred without required approval.");
              if(connection.approval==="unresolved"||connection.access==="unresolved"||connection.serviceNodeId===null)unknowns.add("Service access remains unresolved on "+connection.id+".");
            }
          }
        }
      }
    }
    checkApproval();
    if(graph.nodes.find(n=>n.id===current)?.kind!=="outcome")violations.add("Execution did not finish at a declared outcome.");
    if(reviewed&&(!same(nodes,test.workflow.expectedNodeIds)||!same(edges,test.workflow.expectedEdgeIds)))violations.add("Observed node/edge sequence differs from the reviewed expected path.");
    if(row.status!=="passed"||row.outcome!=="completed")violations.add("The case did not pass and complete normally.");
    const status=violations.size?"failed":unknowns.size?"not_assessed":"passed";
    add("path-"+index,status,[...violations,...unknowns].join(" ")||(reviewed?"Broker-recorded entry, transitions, outcome, loop bounds, approvals and tool assignments matched the reviewed path.":"Broker-recorded controller path met structural, approval and tool-binding rules. Controller smoke paths do not supply reviewed coverage."),caseId);
    if(status==="passed"&&reviewed){
      assessed++;nodes.forEach(id=>visited.add(id));edges.forEach(id=>traversed.add(id));
      for(const event of trace){
        if(event.type==="approval"){const decisions=approvalDecisions.get(event.nodeId)||new Set<boolean>();decisions.add(event.approved);approvalDecisions.set(event.nodeId,decisions);}
        if(event.type==="tool"&&event.nodeId&&event.outcome!=="failed"){const tool=brief.tools.find(t=>t.name===event.name);if(tool)observedBindings.add(event.nodeId+":"+tool.id);}
      }
    }
  });
  result.coverage={visitedNodeIds:graph.nodes.filter(n=>visited.has(n.id)).map(n=>n.id),traversedEdgeIds:graph.edges.filter(e=>traversed.has(e.id)).map(e=>e.id),uncoveredNodeIds:graph.nodes.filter(n=>!visited.has(n.id)).map(n=>n.id),uncoveredEdgeIds:graph.edges.filter(e=>!traversed.has(e.id)).map(e=>e.id)};
  const missing=result.coverage.uncoveredNodeIds.length+result.coverage.uncoveredEdgeIds.length;
  add("coverage",assessed&&!missing?"passed":"not_assessed",missing?"Reviewed passing paths leave "+result.coverage.uncoveredNodeIds.length+" nodes and "+result.coverage.uncoveredEdgeIds.length+" edges uncovered.":"Reviewed passing paths cover every declared node and edge.");
  const missingApprovals=graph.nodes.filter(n=>nodeRequiresApproval(brief,n.id)&&approvalDecisions.get(n.id)?.size!==2).map(n=>n.id);
  add("approval-coverage",missingApprovals.length?"not_assessed":"passed",missingApprovals.length?"Reviewed passing cases must exercise both granted and denied node approval at: "+missingApprovals.join(", ")+".":"Every declared node approval has reviewed grant and denial coverage (or none are declared).");
  const missingBindings=graph.nodes.flatMap(n=>brief.tools.filter(t=>n.capabilityIds.includes(t.id)&&!observedBindings.has(n.id+":"+t.id)).map(t=>n.id+":"+t.id));
  add("binding-coverage",missingBindings.length?"not_assessed":"passed",missingBindings.length?"No reviewed passing case observes an executed or denied tool request for these node/capability bindings: "+missingBindings.join(", ")+".":"Every assigned tool binding has a broker-observed executed or denied request in a reviewed passing case.");
  result.status=checks.some(c=>c.status==="failed")?"failed":checks.length&&checks.every(c=>c.status==="passed")?"passed":"not_assessed";
  return result;
}
