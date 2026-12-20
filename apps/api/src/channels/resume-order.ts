import type {PoolClient} from 'pg';
import {assistantOutputSchema,type AssistantOutput,type Product} from '@copiloto/contracts';
import {createRulesProvider,inspectSafety,validateAssistantOutput} from './assistant.js';
import {collectOrder,isOrderRequest,needsEmojiInterpretation} from './order-language.js';
import {readProducts} from '../catalog-data.js';
import {allergyOrder} from './allergies.js';

type Row=Record<string,any>;
// Called only while settings and this conversation are locked. The operation
// builds a proposal locally; it never reprocesses old events or inserts orders.
export async function prepareResumedOrder(client:PoolClient,row:Row):Promise<AssistantOutput|null>{
  let catalog:Product[];try{catalog=await readProducts(client,true,true);}catch(error){if(error instanceof Error&&error.message==='CATALOG_LIMIT')return null;throw error;}
  const cutoff=Date.now()-30*60*1000;
  const latestOrder=(await client.query('SELECT max(created_at) AS created_at FROM orders WHERE conversation_id=$1',[row.id])).rows[0]?.created_at;
  const handledAt=latestOrder?new Date(latestOrder).getTime():0;
  const events=(await client.query(`SELECT payload,created_at,status,order_id,reason FROM channel_events
    WHERE conversation_id=$1 AND created_at>now()-interval '30 minutes' ORDER BY created_at DESC,id DESC LIMIT 30`,[row.id])).rows;
  const blocked=(event:Row)=>{
    const safety=inspectSafety(event.payload.text,catalog);
    const supported=safety==='special_request'?allergyOrder(event.payload.text,catalog):null;
    const negative=!!supported&&!supported.requiresHuman&&supported.allergy?.status!=='declared';
    return (safety&&!negative)||['product_unavailable','unknown_product','EXTERNAL_ORDER_CHANGED','instruction_injection','special_request','complaint'].includes(event.reason);
  };
  const usable=(value:AssistantOutput)=>value.intent==='order'&&!value.requiresHuman&&value.items.length>0&&value.reason==='collecting_order';
  const clarify=async(value:AssistantOutput,after:number)=>{
    let current=value;
    for(const event of [...events].reverse()){
      if(new Date(event.created_at).getTime()<=after||event.status==='processing'||event.order_id)continue;
      const result=await createRulesProvider().generate({text:event.payload.text,catalog,estimatedMinutes:null,pendingOrder:current},new AbortController().signal);
      const next=allergyOrder(event.payload.text,catalog,current)??validateAssistantOutput(result.output,catalog,event.payload.text,null,current);
      if(next.intent==='order'&&!next.requiresHuman&&next.items.length)current=next;
    }
    return current;
  };
  const proposal=(value:AssistantOutput)=>{
    const context={...value,missingFields:[...new Set([...value.missingFields.filter(f=>f!=='emojiConfirmation'),'resumeConfirmation'])],reason:'collecting_order'};
    const output=collectOrder('',catalog,context);
    if(output.requiresHuman)return null;
    const checked=allergyOrder('',catalog,context)??validateAssistantOutput(output,catalog,'',null,context);
    if(checked.requiresHuman)return null;
    return {...checked,replyDraft:('Retomé la atención automática. Revisa el pedido pendiente antes de continuar.\n\n'+checked.replyDraft).slice(0,4000)};
  };
  const parsed=assistantOutputSchema.safeParse(row.pending_order);
  const pendingAt=row.pending_order_at?new Date(row.pending_order_at).getTime():0;
  if(parsed.success&&usable(parsed.data)&&pendingAt>cutoff&&pendingAt>handledAt&&
    !events.some(event=>new Date(event.created_at).getTime()>pendingAt&&blocked(event)))return proposal(await clarify(parsed.data,pendingAt));
  // Older releases discarded the cart during handover. Recover only a recent
  // explicit request that has no later order or safety-sensitive inbound event.
  // Confirmation is mandatory even when the original request was complete.
  for(let index=0;index<events.length;index++){
    const event=events[index];const at=new Date(event.created_at).getTime();
    if(at<=handledAt)break;
    if(event.order_id||event.status==='processing'||blocked(event))continue;
    if(events.slice(0,index).some(blocked))continue;
    const text=event.payload.text as string;
    if(!isOrderRequest(text,catalog)&&!needsEmojiInterpretation(text))continue;
    const result=await createRulesProvider().generate({text,catalog,estimatedMinutes:null},new AbortController().signal);
    const output=allergyOrder(text,catalog)??validateAssistantOutput(result.output,catalog,text);
    if(output.intent!=='order'||output.requiresHuman||!output.items.length)continue;
    return proposal({...await clarify(output,at),reason:'collecting_order'});
  }
  return null;
}
