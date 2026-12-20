import {createHash} from 'node:crypto';
import type {AllergyContext,AssistantOutput,Product} from '@copiloto/contracts';
import {collectOrder,isOrderRequest,isDeliveryClarification,needsEmojiInterpretation} from './order-language.js';
import {inspectSafety,validateAssistantOutput} from './assistant.js';
import {prepareOmissions,applyOmissions} from './omissions.js';

const norm=(text:string)=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
// Conservative ingredient matches only exclude products. Absence of a match
// never establishes that a meal is safe; staff review remains mandatory.
const groups:Record<string,string[]>={
  mariscos:['marisco','crustaceo','camaron','gamba','langostino','cangrejo','jaiba','surimi','kanikama','molusco','pulpo','calamar','mejillon','almeja','ostra'],
  pescado:['pescado','salmon','atun','surimi','kanikama','bonito','anchoa'],
  leche:['leche','lacteo','lactosa','queso','crema','mantequilla','yogur'],
  huevo:['huevo','mayonesa'],gluten:['gluten','trigo','panko','tempura','furai','pan rallado','apanado'],
  soya:['soya','soja','tofu'],sesamo:['sesamo','ajonjoli'],mani:['mani','cacahuete','cacahuate'],
  'frutos secos':['frutos secos','nuez','nueces','almendra','avellana','pistacho','anacardo','castana'],
};
export function conflictingAllergens(product:Pick<Product,'name'|'description'|'allergens'>,allergens:string[]):string[]{
  const description=norm([product.name,product.description??'',...(product.allergens??[])].join(' '));
  return allergens.filter(allergen=>{
    const value=norm(allergen);const family=Object.entries(groups).find(([key,words])=>value===key||words.some(word=>new RegExp('\\b'+word+'(?:es|s)?\\b').test(value)));
    const words=family?family[1]:[value.replace(/^(?:al?|a la|a los|a las)\s+/, '').trim()];
    return words.some(word=>word.length>1&&new RegExp('(?:^|[^a-z0-9])'+word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:es|s)?(?=$|[^a-z0-9])').test(description));
  });
}
const emptyAllergy=():AllergyContext=>({status:'unknown',allergens:[],excludedProductIds:[],catalogVersion:''});
const displayName=(name:string)=>name.replace(/\s*\((?:demo|simulación|simulacion|prueba)\)/gi,'').trim();
const emptyOrder=():AssistantOutput=>({intent:'order',items:[],deliveryMode:null,deliveryAddress:null,missingFields:[],requiresHuman:false,reason:'collecting_order',replyDraft:''});
const yes=(value:string)=>/^(?:si(?:,? confirmo)?|sip|confirmo(?: el pedido)?|correcto)[.! ]*$/.test(norm(value).trim());
const allergenValue=(value:string)=>norm(value).trim().replace(/^(?:a las|a los|a la|al|a|la|los|las|el)\s+/,'').replace(/[.!?;]+$/,'').trim();

function declaration(text:string,pending:AssistantOutput|null|undefined,catalog:Product[]){
  const value=norm(text);const awaiting=!!pending?.missingFields.includes('allergyResponse');
  const negative=/\b(?:(?:no (?:tengo|tenemos|presento)|sin|ninguna) (?:alergias?|intolerancias?)(?: (?:alimentarias?|conocidas?))?|no soy alergic[oa](?: a nada)?)\b/.exec(value);
  if(negative){const remaining=(text.slice(0,negative.index)+text.slice(negative.index+negative[0].length)).replace(/^[\s,;.]+|[\s,;.]+$/g,'').replace(/\s+y\s*$/,'');return {text:/^no[,.! ]*$/i.test(remaining)?'':remaining,none:true,allergens:[] as string[]};}
  if(awaiting&&/^(?:no|ninguna|ninguno|no,? ninguna)[.! ]*$/.test(value.trim()))return {text:'',none:true,allergens:[] as string[]};
  const positive=/\b(?:(?:yo |y )?(?:(?:soy|somos|es|tengo|tenemos) )?(?:alergi\w*|intoleran\w*|celiac\w*)(?: (?:a|al|a la|a los|a las))?|sin gluten)\b/.exec(value);
  if(positive){
    const start=positive.index;const tail=value.slice(start);const end=/[,;.](?=\s*(?:quiero|quisiera|necesito|\d+\s|para (?:retiro|delivery)))|\s+y\s+(?=(?:quiero|quisiera|necesito)\b)/.exec(tail);
    const length=end?end.index:tail.length;let target=tail.slice(positive[0].length,length);
    if(/celiac|sin gluten/.test(positive[0]))target='gluten';
    const allergens=target.split(/\s+y\s+|,|\s+e\s+/).map(allergenValue).filter(Boolean);
    return {text:(text.slice(0,start)+text.slice(start+length)).replace(/^[\s,;.]+|[\s,;.]+$/g,'').replace(/\s+y\s*$/,''),none:false,allergens};
  }
  if(awaiting&&yes(text))return {text:'',none:false,allergens:[] as string[]};
  if(awaiting&&!catalog.some(p=>norm(p.name)===value.trim())&&!pending?.missingFields.some(field=>field.startsWith('emojiChoice:')||field.startsWith('quantity:'))&&/^[\p{L} ,áéíóúñü-]{2,100}$/u.test(text.trim())&&!/\b(?:retiro|delivery|menu|carta|confirmo|pedido|gracias|hola|quiero|tengo|detalle|reconocido|se|dos|tres|cuatro|cinco)\b/.test(value)&&!isOrderRequest(text,[]))
    return {text:'',none:false,allergens:text.split(/,|\s+y\s+/).map(allergenValue).filter(Boolean)};
  return null;
}

// Server-owned deterministic workflow, repeated against the locked live catalog
// before persistence. Model-supplied allergy declarations are never trusted.
export function allergyOrder(text:string,catalog:Product[],pending?:AssistantOutput|null,estimatedMinutes:number|null=null):AssistantOutput|null{
  const safety=inspectSafety(text,catalog);
  if(safety&&safety!=='special_request')return null;
  if(pending?.missingFields.some(field=>['allergyConfirmation','customizationConfirmation'].includes(field))&&/^no[.! ]*$/.test(norm(text).trim())&&!pending.missingFields.includes('allergyResponse'))return {...pending,reason:'collecting_order',missingFields:[...new Set([...pending.missingFields,'allergyCorrection'])],replyDraft:'De acuerdo. Indica los productos y cantidades que quieres corregir. Volveré a mostrarte el resumen antes de crear el pedido.'};
  if(pending?.missingFields.includes('allergyCorrection')&&yes(text))return {...pending,replyDraft:'Primero indica los productos y cantidades que quieres corregir. Todavía no se ha creado el pedido.'};
  const omissions=prepareOmissions(text,catalog,pending);
  const declared=declaration(omissions.text,pending,catalog);
  if(declared&&(declared.allergens.length>20||declared.allergens.some(value=>value.length>80)))return null;
  const faq=/\b(?:menu|carta|catalogo|promociones|que promociones|precios)\b/.test(norm(text));
  if(!declared&&faq)return null;
  if(!declared&&!pending&&!omissions.touched&&!isOrderRequest(text,catalog)&&!needsEmojiInterpretation(text))return null;
  const allergy:AllergyContext=structuredClone(pending?.allergy??emptyAllergy());
  if(declared?.allergens.length){allergy.status='declared';allergy.allergens=[...new Set([...allergy.allergens,...declared.allergens])];if(allergy.allergens.length>20)return null;}
  else if(declared?.none&&allergy.status!=='declared')allergy.status='none';
  const confirmed=!!pending?.missingFields.some(field=>['allergyConfirmation','customizationConfirmation'].includes(field))&&yes(text)&&!declared;
  const input=confirmed?(needsEmojiInterpretation('',pending)?text:''):declared?.text??omissions.text;
  if(inspectSafety(input,catalog))return null;
  const cart=pending?{...pending,items:pending.items.map(item=>({...item,notes:''})),missingFields:pending.missingFields.filter(field=>!['allergyResponse','allergyConfirmation','allergyCorrection','customizationConfirmation','productAndQuantity'].includes(field)&&!field.startsWith('omissionTarget:')),allergy:undefined}:null;
  let output:AssistantOutput;
  if(!input.trim()&&!cart?.items.length)output=cart??emptyOrder();
  else {
    const collected=collectOrder(input,catalog,cart);
    if(collected.requiresHuman)return null;
    output=validateAssistantOutput(collected,catalog,input,estimatedMinutes,cart);
    if(output.requiresHuman)return output;
  }
  if(!applyOmissions(output,omissions,pending))return null;
  const excluded=allergy.status==='declared'?output.items.filter(item=>{const product=catalog.find(p=>p.id===item.productId);return product&&conflictingAllergens(product,allergy.allergens).length;}):[];
  allergy.excludedProductIds=[...new Set([...allergy.excludedProductIds,...excluded.map(item=>item.productId)])].slice(0,100);
  output.items=output.items.filter(item=>!excluded.some(removed=>removed.productId===item.productId));
  const version=createHash('sha256').update(JSON.stringify(catalog.map(p=>[p.id,p.version,p.available,p.description,p.allergens]))).digest('hex');
  const sameCatalog=allergy.catalogVersion===version;allergy.catalogVersion=version;
  output.allergy=allergy;
  const customized=output.items.some(item=>item.notes)||output.missingFields.some(field=>field.startsWith('omissionTarget:'));
  if(customized&&(!confirmed||!sameCatalog||omissions.touched||output.missingFields.length))output.missingFields.push('customizationConfirmation');
  if(allergy.status==='none'&&output.items.length&&!customized)return output;
  const lines=output.items.slice(0,12).map(item=>'• '+item.quantity+' x '+displayName(catalog.find(p=>p.id===item.productId)!.name)+(item.notes?' — '+item.notes:''));
  if(output.items.length>12)lines.push('Y '+(output.items.length-12)+' productos más; el personal revisará la lista completa.');
  const removed=allergy.excludedProductIds.map(id=>catalog.find(p=>p.id===id)?.name).filter((name):name is string=>!!name).map(displayName);
  const delivery='\nModalidad: '+(output.deliveryMode==='retiro'?'Retiro en el local':output.deliveryMode==='delivery'?'Delivery':'Por indicar')+(output.deliveryAddress?'\nDirección: '+output.deliveryAddress:'');
  const total=output.items.reduce((sum,item)=>sum+item.quantity*catalog.find(p=>p.id===item.productId)!.priceClp,0);
  const questions:string[]=[];
  const unclear=output.missingFields.filter(field=>field.startsWith('omissionTarget:')).map(field=>field.slice('omissionTarget:'.length));
  if(unclear.length)questions.push('¿A qué producto aplico «sin '+unclear.join(' y sin ')+'»? Indica el nombre exacto de la carta.');
  if(customized)questions.push('Anoté las indicaciones para cocina. Se mantiene el precio del producto; el personal confirmará la preparación.');
  if(customized&&allergy.status==='none'&&output.missingFields.includes('customizationConfirmation')&&!output.missingFields.some(field=>field!=='customizationConfirmation'))questions.push('¿Confirmas los productos y sus indicaciones? Responde «sí, confirmo».');
  output.missingFields=output.missingFields.filter(field=>!['allergyResponse','allergyConfirmation'].includes(field));
  if(allergy.status==='unknown'){
    output.missingFields.push('allergyResponse');
    questions.push(declared&&!declared.none?'¿A qué alimento eres alérgico o intolerante? Indica su nombre.':'Antes de crear el pedido, ¿tú o alguien que lo consumirá tiene alguna alergia o intolerancia alimentaria? Indica a qué alimento, o responde «no tengo alergias».');
  }
  if(!output.items.length){output.missingFields.push('productAndQuantity');questions.push('Indica otro producto de la carta y su cantidad. No crearé un pedido vacío.');}
  if(allergy.status==='declared'){
    if(!confirmed||!sameCatalog||excluded.length||output.missingFields.length)output.missingFields.push('allergyConfirmation');
    questions.push('El personal debe revisar ingredientes y contaminación cruzada antes de aceptar el pedido. Los productos restantes todavía requieren esa revisión.');
    if(output.items.length&&output.missingFields.includes('allergyConfirmation'))questions.push('¿Aceptas el pedido con estos productos y exclusiones? Responde «sí, confirmo».');
  }
  if(!output.missingFields.length){
    output.reason='draft_requires_confirmation';
    output.replyDraft=('Preparé tu borrador para revisión:\n\n'+lines.join('\n')+'\n\nTotal: $'+new Intl.NumberFormat('es-CL').format(total)+' CLP'+delivery+(allergy.status==='declared'?'\nAlergia declarada: '+allergy.allergens.join(', '):'')+(removed.length?'\nProductos excluidos: '+removed.join(', '):'')+'\n\n'+(allergy.status==='declared'?'El personal debe revisar ingredientes y contaminación cruzada antes de confirmar para cocina.':'Las indicaciones quedaron registradas para cocina. El equipo confirmará disponibilidad y preparación.')).slice(0,4000);
    return output;
  }
  const details=output.reason==='collecting_order'&&output.replyDraft?output.replyDraft.slice(0,1400)+'\n\n':'';
  output.reason='collecting_order';
  output.replyDraft=(details+(allergy.status==='declared'?'Alergia registrada: '+allergy.allergens.join(', ')+'\n\n':'')+(removed.length?'Excluí del pedido: '+removed.join(', ')+'. Las promociones afectadas se retiran completas, sin sustituir ingredientes ni cambiar su precio.\n\n':'')+'Pedido pendiente:\n'+(lines.join('\n')||'Sin productos seleccionados')+'\n\nTotal de productos: $'+new Intl.NumberFormat('es-CL').format(total)+' CLP'+delivery+'\n\n'+questions.join('\n\n')+'\n\nTodavía no se ha creado el pedido.').slice(0,4000);
  return output;
}
