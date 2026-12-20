import type {AssistantOutput,Product} from '@copiloto/contracts';
import {productMentions} from './order-language.js';
const norm=(text:string)=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const ingredients:Record<string,string>={tomate:'tomate',cebolla:'cebolla',cebollin:'cebollín',palta:'palta',aguacate:'palta',mayo:'mayonesa',mayonesa:'mayonesa',mostaza:'mostaza',ketchup:'ketchup',queso:'queso','queso crema':'queso crema',pepino:'pepino',sesamo:'sésamo',ajonjoli:'sésamo',teriyaki:'teriyaki','salsa teriyaki':'teriyaki','salsa de soya':'salsa de soya',soya:'salsa de soya',soja:'salsa de soya',aji:'ají',cilantro:'cilantro',zanahoria:'zanahoria',lechuga:'lechuga',pimenton:'pimentón',aceitunas:'aceitunas',sal:'sal'};
const ingredientPattern=Object.keys(ingredients).sort((a,b)=>b.length-a.length).join('|');
const removal=new RegExp('\\b(?:sin|quitale|quitar|quita|sacale|sacar|saca|no (?:le )?(?:pongas|ponga|agregues))\\s+(?:(?:el|la|los|las)\\s+)?((?:'+ingredientPattern+')(?:\\s+(?:y|ni)\\s+(?:'+ingredientPattern+'))*)(?=$|[^a-z0-9])','g');
type Instruction={ingredients:string[];productId?:string;all:boolean};
export interface OmissionPlan{text:string;instructions:Instruction[];touched:boolean}
export function prepareOmissions(text:string,catalog:Product[],pending?:AssistantOutput|null):OmissionPlan{
  const folded=norm(text);const mentions=productMentions(folded,catalog);const instructions:Instruction[]=[];
  // Positions are measured in the normalized string only. The original address
  // stays intact: use a character offset map when removing modifier spans.
  let mapped='';const offsets:{start:number;end:number}[]=[];let offset=0;
  for(const character of text){const value=character.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();for(let i=0;i<value.length;i++)offsets.push({start:offset,end:offset+character.length});mapped+=value;offset+=character.length;}
  const rawMatches=[...mapped.matchAll(removal)];let cleaned=text;
  for(const match of rawMatches){
    const before=norm(mapped.slice(0,match.index));const localMentions=productMentions(before,catalog);const previous=localMentions.at(-1);
    const following=mapped.slice(match.index+match[0].length);const afterMention=productMentions(following,catalog);
    const trailingTarget=/^\s+(?:en|para|a|al)\s+(?:el |la |los |las )?/.test(following)&&afterMention.length===1?afterMention[0]:undefined;
    const all=/\b(?:todo|todos|todas|ambos|ambas)(?:\s+los\s+productos)?\s*$/.test(before);
    // A request about only some units must not be copied to every unit.
    const subset=(previous&&/\b(?:uno|una|1)\s*$/.test(before.slice(previous.end)))||(!previous&&pending?.items.length===1&&pending.items[0]!.quantity>1&&/\b(?:uno|una|1)\s*$/.test(before))||/\b(?:uno|una|1) de (?:los|las)\b/.test(before);
    const pendingId=pending?.items.length===1?pending.items[0]!.productId:undefined;
    instructions.push({ingredients:match[1]!.split(/\s+(?:y|ni)\s+/).map(value=>ingredients[value]!),...(subset?{}:{productId:trailingTarget?.productId??previous?.productId??pendingId}),all:!subset&&all});
  }
  for(const match of [...rawMatches].reverse())cleaned=cleaned.slice(0,offsets[match.index]!.start)+cleaned.slice(offsets[match.index+match[0].length-1]!.end);
  const waiting=pending?.missingFields.filter(field=>field.startsWith('omissionTarget:'))??[];
  if(waiting.length&&mentions.length===1&&pending?.items.some(item=>item.productId===mentions[0]!.productId)){
    instructions.push({ingredients:waiting.map(field=>field.slice('omissionTarget:'.length)),productId:mentions[0]!.productId,all:false});
  }
  // A separate modifier message may identify an existing line without changing
  // its quantity. Only discard its text if it contains no other instruction.
  if(pending&&(rawMatches.length||waiting.length)){
    let remainder=norm(cleaned);for(const mention of [...productMentions(remainder,catalog)].reverse())remainder=remainder.slice(0,mention.index)+remainder.slice(mention.end);
    if(!remainder.replace(/\b(?:el|la|los|las|mi|mis|por favor|en|al|a|para|todo|todos|todas|ambos|ambas|y)\b/g,'').replace(/[\s,;.!?¿¡]+/g,''))cleaned='';
  }
  cleaned=cleaned.replace(/\b(?:todo|todos|todas|ambos|ambas)\s*(?=[,;.!? ]*$)/gi,'').replace(/[,;]\s*(?=[,;.!?]|$)/g,'').trim();
  return {text:cleaned,instructions,touched:instructions.length>0};
}
export function applyOmissions(output:AssistantOutput,plan:OmissionPlan,pending?:AssistantOutput|null){
  output.missingFields=output.missingFields.filter(field=>!field.startsWith('omissionTarget:')&&field!=='customizationConfirmation');
  const unresolved:string[]=[];
  for(const item of output.items){const prior=pending?.items.find(previous=>previous.productId===item.productId);if(prior?.notes)item.notes=prior.notes;}
  for(const instruction of plan.instructions){
    const targets=output.items.filter(item=>instruction.all||instruction.productId===item.productId);
    if(!targets.length){unresolved.push(...instruction.ingredients);continue;}
    for(const item of targets){const notes=[...new Set([...(item.notes?item.notes.split('; '):[]),...instruction.ingredients.map(ingredient=>'Sin '+ingredient)])].join('; ');if(notes.length>500)return false;item.notes=notes;}
  }
  if(!plan.touched)unresolved.push(...(pending?.missingFields.filter(field=>field.startsWith('omissionTarget:')).map(field=>field.slice('omissionTarget:'.length))??[]));
  output.missingFields.push(...[...new Set(unresolved)].map(ingredient=>'omissionTarget:'+ingredient));
  return true;
}
