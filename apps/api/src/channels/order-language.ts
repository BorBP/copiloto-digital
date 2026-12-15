import type { AssistantOutput, Product } from '@copiloto/contracts';
const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = (s: string) => s.replace(/\s*\((?:demo|simulacion|simulación|prueba)\)/gi, '').trim();
const quantities: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
};
const amount = '[0-9]{1,3}|unos|unas|un|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez';
const deliveryClarification =
  /^(?:solo era para referenciar el pedido a|lo quiero(?: para)?|el pedido es(?: para)?|es(?: para)?|prefiero|quiero(?: para)?|era(?: para)?)\s+(retiro|delivery|a domicilio|para llevar)[.!? ]*$/;
export const isDeliveryClarification = (text: string) => deliveryClarification.test(norm(text));
function orderText(text: string, catalog: Product[], pending?: AssistantOutput | null) {
  let value = norm(clean(text))
    .replace(/\bquuero\b/g, 'quiero')
    .replace(/\b(?:hanrroll|hanroll|handrroll)(s)?\b/g, (_m, s) => 'handroll' + (s ?? ''));
  value = value.replace(/\bdo(?=\s+(?:handrolls?|completos?|bebidas?|papas)\b)/g, 'dos');
  // Resolve an omitted family only from an explicit preceding family, or one
  // unambiguous family in this customer's pending cart. Never match by flavor alone.
  value = value.replace(
    new RegExp('\\b(' + amount + ')\\s+de\\s+(pollo|camaron)\\b', 'g'),
    (match, count, flavor, offset) => {
      const previous = [...value.slice(0, offset).matchAll(/\b(handrolls?|sandwich(?:es)?)\b/g)].at(
        -1,
      )?.[1];
      const families = pending?.items
        .map((i) => catalog.find((p) => p.id.toLowerCase() === i.productId)?.name)
        .filter(Boolean)
        .map((n) => norm(clean(n!)).split(' ')[0]);
      const family =
        previous?.replace(/s$/, '') ??
        (families && new Set(families).size === 1 ? families[0] : null);
      if (
        !family ||
        catalog.filter((p) => norm(clean(p.name)) === family + ' de ' + flavor).length !== 1
      )
        return match;
      return count + ' ' + family + ' de ' + flavor;
    },
  );
  return value;
}
function names(p: Product, catalog: Product[]) {
  const n = norm(clean(p.name));
  const patterns = [esc(n)];
  if (n.startsWith('handroll de ')) patterns.push('handrolls? de ' + esc(n.slice(12)));
  if (n === 'handroll vegetariano') patterns.push('handrolls? vegetarian[oa]s?');
  if (n.startsWith('completo '))
    patterns.push(
      'completos? ' +
        n
          .slice(9)
          .split(' ')
          .map((w) => esc(w) + 's?')
          .join(' '),
    );
  if (
    n === 'papas fritas' &&
    catalog.filter((p) => norm(clean(p.name)).startsWith('papas')).length === 1
  )
    patterns.push('(?:porciones? de )?papas(?: fritas)?');
  const beverage = /^bebida ([0-9]+) ml$/.exec(n);
  if (beverage) {
    patterns.push('bebidas? (?:de )?' + beverage[1] + '(?: ?ml)?');
    if (catalog.filter((p) => /^bebida\b/.test(norm(clean(p.name)))).length === 1)
      patterns.push('bebidas?');
  }
  return patterns.sort((a, b) => b.length - a.length).join('|');
}
export function isOrderRequest(text: string, catalog: Product[]) {
  const value = orderText(text, catalog);
  if (
    /\b(?:precio|precios|cuanto|cuesta|cuestan|vale|valen|tienen|hay|disponible|disponibilidad|menu|carta|recomiend\w*)\b/.test(
      value,
    )
  )
    return false;
  if (/\b(?:quiero|quisiera|dame|pedido)\b/.test(value)) return true;
  if (
    new RegExp('(?:^|\\s)(?:' + amount + ')\\s+(?:bebidas?|handrolls?|papas|completos?)\\b').test(
      value,
    )
  )
    return true;
  return catalog.some((p) =>
    new RegExp(
      '(?:^|[^\\p{L}\\p{N}])(?:' +
        amount +
        ')\\s+(?:x\\s*)?(?:' +
        names(p, catalog) +
        ')(?=$|[^\\p{L}\\p{N}])',
      'u',
    ).test(value),
  );
}
export function catalogSafetyText(text: string, catalog: Product[]) {
  let value = orderText(text, catalog);
  for (const p of catalog.filter((p) => /\bvegetariano\b/.test(norm(clean(p.name)))))
    value = value.replace(
      new RegExp('(?:' + names(p, catalog) + ')(?=$|[^\\p{L}\\p{N}])', 'gu'),
      (match) => match.replace(/\bvegetarian[oa]s?\b/g, ''),
    );
  return value;
}
const empty = (): AssistantOutput => ({
  intent: 'order',
  items: [],
  deliveryMode: null,
  deliveryAddress: null,
  missingFields: [],
  requiresHuman: false,
  reason: 'draft_requires_confirmation',
  replyDraft: '',
});
const handoff = (reason: string): AssistantOutput => ({
  ...empty(),
  intent: 'human',
  requiresHuman: true,
  reason,
  missingFields: ['productAndQuantity'],
  replyDraft:
    'Necesito que el equipo revise los productos o cantidades para tomar correctamente tu pedido.',
});
function collectTextOrder(
  text: string,
  catalog: Product[],
  pending?: AssistantOutput | null,
): AssistantOutput {
  const original = clean(text);
  text = orderText(text, catalog, pending);
  let remainder = norm(text);
  const current = empty();
  const delivery =
    /(?:\s+|^)(?:para\s+)?(?:delivery|a domicilio)(?:\s+(?:a|en)\s+(.+))?[.!?]*$/i.exec(
      text.trim(),
    );
  if (delivery) {
    current.deliveryMode = 'delivery';
    const originalDelivery =
      /(?:\s+|^)(?:para\s+)?(?:delivery|a domicilio)(?:\s+(?:a|en)\s+(.+))?[.!?]*$/i.exec(
        original.trim(),
      );
    current.deliveryAddress = originalDelivery?.[1]?.trim().replace(/[.!?]+$/, '') || null;
    remainder = norm(text.slice(0, delivery.index));
  } else {
    const pickup = /\b(?:para\s+)?(?:retiro(?:\s+en\s+(?:el\s+)?local)?|para llevar)\b[.!?]*$/.exec(
      remainder,
    );
    if (pickup) {
      current.deliveryMode = 'retiro';
      remainder = remainder.slice(0, pickup.index).trim();
    }
  }
  const uncertain = new Set<string>();
  const touched = new Set<string>();
  const sharedFries =
    /\bcada (?:orden|pedido|producto|uno) con (?:su|una) porcion de papas(?: fritas)?\b/g;
  if (sharedFries.test(remainder)) {
    const fries = catalog.filter((p) => norm(clean(p.name)) === 'papas fritas');
    if (fries.length !== 1) return handoff('ambiguous_order');
    uncertain.add(fries[0].id.toLowerCase());
    touched.add(fries[0].id.toLowerCase());
    remainder = remainder.replace(sharedFries, ' ');
  }
  for (const product of [...catalog].sort((a, b) => b.name.length - a.name.length)) {
    const pattern = new RegExp(
      '(?:^|[^\\p{L}\\p{N}])(' +
        amount +
        ')(?:\\s+x?\\s*|\\s*x\\s*)(?:' +
        names(product, catalog) +
        ')(?=$|[^\\p{L}\\p{N}])',
      'gu',
    );
    remainder = remainder.replace(pattern, (_match, count: string) => {
      const id = product.id.toLowerCase();
      touched.add(id);
      if (['unos', 'unas'].includes(count)) uncertain.add(id);
      else {
        const quantity = quantities[count] ?? Number(count);
        const existing = current.items.find((i) => i.productId === id);
        if (existing) existing.quantity += quantity;
        else current.items.push({ productId: id, quantity, notes: '' });
      }
      return ' ';
    });
  }
  // A stand-alone quantity answers one explicitly outstanding quantity question.
  const outstanding = pending?.missingFields.filter((f) => f.startsWith('quantity:')) ?? [];
  if (!touched.size && outstanding.length === 1) {
    const reply = new RegExp('^(' + amount + ')(?:\\s+porcion(?:es)?)?[.! ]*$').exec(remainder);
    if (reply && !['unos', 'unas'].includes(reply[1])) {
      const id = outstanding[0].slice(9);
      current.items.push({
        productId: id,
        quantity: quantities[reply[1]] ?? Number(reply[1]),
        notes: '',
      });
      touched.add(id);
      remainder = '';
    }
  }
  if (
    !touched.size &&
    pending?.deliveryMode === 'delivery' &&
    pending.missingFields.includes('deliveryAddress') &&
    /^(?:calle|avenida|av\.?|pasaje|pje\.?|camino|ruta)\s+.{1,450}\b\d+[a-z]?\b/i.test(
      text.trim(),
    ) &&
    text.trim().length <= 500
  ) {
    current.deliveryMode = 'delivery';
    current.deliveryAddress = original.trim();
    remainder = '';
  }
  const unknown = remainder
    .replace(
      /\b(?:hola|quiero|quisiera|necesito|dame|pedido|por favor|gracias|y|ademas|de|mas)\b/g,
      '',
    )
    .replace(/[\s,:;.!?¡¿+-]+/g, '');
  if (unknown || (!touched.size && !pending)) return handoff('ambiguous_order');
  // A complete explicit request replaces an unfinished cart; a bare refinement
  // replaces the named product's quantity rather than adding it again.
  const replace =
    /\b(?:quiero|quisiera|dame)\b/.test(norm(text)) && current.deliveryMode && touched.size;
  const output =
    pending && !replace
      ? {
          ...pending,
          items: pending.items.filter((i) => !touched.has(i.productId)),
          missingFields: [],
          requiresHuman: false,
        }
      : empty();
  output.intent = 'order';
  output.reason = 'draft_requires_confirmation';
  if (pending && !replace)
    for (const f of pending.missingFields)
      if (f.startsWith('quantity:') && !touched.has(f.slice(9))) uncertain.add(f.slice(9));
  output.items.push(...current.items);
  if (current.deliveryMode) {
    output.deliveryMode = current.deliveryMode;
    output.deliveryAddress = current.deliveryAddress;
  }
  if (
    !output.items.length &&
    !uncertain.size &&
    !pending?.missingFields.some((f) => f.startsWith('emojiChoice:'))
  )
    return handoff('ambiguous_order');
  if (output.items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > 100))
    return handoff('invalid_quantity');
  output.missingFields = [...uncertain].map((id) => 'quantity:' + id);
  if (!output.deliveryMode) output.missingFields.push('deliveryMode');
  if (output.deliveryMode === 'delivery' && !output.deliveryAddress)
    output.missingFields.push('deliveryAddress');
  // A reply to the address question may consist of an address only; no implicit
  // extraction from unrelated messages is attempted in this version.
  if (output.missingFields.length) {
    output.reason = 'collecting_order';
    const lines = output.items.map(
      (i) =>
        '• ' +
        i.quantity +
        ' x ' +
        clean(catalog.find((p) => p.id.toLowerCase() === i.productId)?.name ?? 'Producto'),
    );
    for (const id of uncertain)
      lines.push(
        '• ' +
          clean(catalog.find((p) => p.id.toLowerCase() === id)?.name ?? 'Producto') +
          ' — cantidad por indicar',
      );
    const questions = [...uncertain].map(
      (id) =>
        '¿Cuántas porciones de ' +
        clean(catalog.find((p) => p.id.toLowerCase() === id)?.name ?? 'ese producto') +
        ' quieres en total?',
    );
    if (!output.deliveryMode) questions.push('¿Lo quieres para retiro o delivery?');
    if (output.deliveryMode === 'delivery' && !output.deliveryAddress)
      questions.push('¿Cuál es la dirección completa? Puedes responder «delivery a ...».');
    output.replyDraft = (
      'Estoy tomando tu pedido:\n\n' +
      lines.join('\n') +
      '\n\n' +
      questions.join('\n') +
      '\n\nAún no está confirmado.'
    ).slice(0, 4000);
  }
  return output;
}

const emojiFamilies: Record<string, RegExp> = {
  '🌭': /^completo\b/,
  '🍟': /^papas fritas$/,
  '🥤': /^bebida\b/,
  '💧': /^agua\b/,
  '🍣': /^(?:handroll|sushi|maki|nigiri)\b/,
  '🍔': /^hamburguesa\b/,
  '🍕': /^pizza\b/,
  '🥪': /^sandwich\b/,
  '🥟': /^empanada\b/,
  '🌯': /^(?:burrito|wrap)\b/,
};
const decorative = /[👍👌😊🙂😋🤤🙏❤👋✅]|\uFE0F/gu;
export function needsEmojiInterpretation(text: string, pending?: AssistantOutput | null) {
  if (
    /\b(?:menu|carta|catalogo|precio|precios|cuanto cuesta|cuanto vale|disponibilidad)\b/.test(
      norm(text),
    )
  )
    return false;
  return (
    /\p{Extended_Pictographic}|[0-9]\uFE0F?\u20E3/u.test(text) ||
    !!pending?.missingFields.some(
      (f) =>
        f === 'emojiConfirmation' || f === 'resumeConfirmation' || f.startsWith('emojiChoice:'),
    )
  );
}

// A pictogram is a proposal, never an instruction to silently add an item.
// Ambiguous/unlisted food asks for a catalog name; the customer confirms the
// final interpretation before a draft can be inserted.
export function collectOrder(
  text: string,
  catalog: Product[],
  pending?: AssistantOutput | null,
): AssistantOutput {
  if (pending) {
    const clarified = deliveryClarification.exec(norm(text));
    if (clarified) text = clarified[1];
  }
  if (!needsEmojiInterpretation(text, pending)) return collectTextOrder(text, catalog, pending);
  const normalized = norm(text);
  const confirmationFields = ['emojiConfirmation', 'resumeConfirmation'];
  const waiting = !!pending?.missingFields.some((field) => confirmationFields.includes(field));
  const yes = /^(?:si(?:,? confirmo)?|sip|confirmo(?: el pedido)?|correcto)[.! ]*$/.test(
    normalized,
  );
  if (waiting && yes) {
    if (pending!.missingFields.some((f) => !confirmationFields.includes(f)))
      return {
        ...pending!,
        replyDraft: (
          'Antes de confirmar necesito los datos pendientes.\n\n' +
          pending!.replyDraft.replace(/^Antes de confirmar necesito los datos pendientes\.\n\n/, '')
        ).slice(0, 4000),
      };
    return {
      ...pending!,
      missingFields: [],
      reason: 'draft_requires_confirmation',
      replyDraft: '',
    };
  }
  if (
    waiting &&
    /^(?:tomaron(?: entonces)? mi pedido|(?:ya )?(?:tomaron|recibieron|registraron) (?:mi |el )?pedido|esta (?:tomado|registrado|confirmado) (?:mi |el )?pedido)[¿?!. ]*$/.test(
      normalized.replace(/^¿/, ''),
    )
  )
    return {
      ...pending!,
      replyDraft: (
        'Todavía no he creado el pedido. Revisa la propuesta y completa los datos pendientes; después responde «sí, confirmo».\n\n' +
        pending!.replyDraft.replace(/^Todavía no he creado el pedido\.[\s\S]*?\n\n/, '')
      ).slice(0, 4000),
    };
  if (waiting && /^no[.! ]*$/.test(normalized))
    return {
      ...empty(),
      reason: 'collecting_order',
      missingFields: ['productAndQuantity'],
      replyDraft:
        'De acuerdo. Indícame los productos y cantidades correctos para preparar otra propuesta.',
    };
  let value = text.replace(/([0-9])\uFE0F?\u20E3/gu, '$1');
  const choices = new Map<string, number>();
  for (const field of pending?.missingFields ?? []) {
    const match = /^emojiChoice:([a-f0-9]+):(\d+)$/.exec(field);
    if (match) choices.set(match[1], Number(match[2]));
  }
  // Map pins mark location/modality, never food. Also repair pending proposals
  // created by the earlier version that asked which product the pin represented.
  choices.delete('1f4cd');
  choices.delete('1f4cc');
  value = value.replace(/[📍📌]\uFE0F?/gu, ' ');
  const previousChoices = new Set(choices.keys());
  const newChoices = new Set<string>();
  let inferred = /[0-9]\uFE0F?\u20E3/u.test(text);
  const familyProducts = (symbol: string) =>
    catalog.filter((p) => emojiFamilies[symbol]?.test(norm(clean(p.name))));
  const symbols = Object.keys(emojiFamilies).join('|');
  value = value.replace(
    new RegExp('(?:\\b(' + amount + ')\\s*)?(' + symbols + ')\\uFE0F?', 'gu'),
    (_match, count: string | undefined, symbol: string) => {
      inferred = true;
      const options = familyProducts(symbol);
      if (count && ['unos', 'unas'].includes(norm(count)) && options.length === 1)
        return ' ' + count + ' ' + clean(options[0].name) + ' y ';
      const quantity = count ? (quantities[norm(count)] ?? Number(count)) : 1;
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100)
        return ' cantidad invalida ';
      if (options.length === 1) return ' ' + quantity + ' ' + clean(options[0].name) + ' y ';
      const code = symbol.codePointAt(0)!.toString(16);
      newChoices.add(code);
      choices.set(code, (choices.get(code) ?? 0) + quantity);
      return ' ';
    },
  );
  value = value
    .replace(/(?:🚚|🛵)\uFE0F?/gu, () => {
      inferred = true;
      return ' delivery ';
    })
    .replace(decorative, '');
  // Other pictograms cannot be priced or interpreted from appearance alone.
  value = value.replace(/\p{Extended_Pictographic}/gu, (symbol) => {
    inferred = true;
    const code = symbol.codePointAt(0)!.toString(16);
    newChoices.add(code);
    choices.set(code, (choices.get(code) ?? 0) + 1);
    return ' ';
  });
  // A complete replacement written with catalog names must not remain trapped
  // behind unresolved symbols from an earlier proposal.
  if (
    !inferred &&
    /\b(?:quiero|quisiera|dame)\b/.test(norm(value)) &&
    /\b(?:retiro|delivery|a domicilio|para llevar)\b/.test(norm(value)) &&
    catalog.some((p) =>
      new RegExp(
        '\\b(?:' + amount + ')\\s+(?:' + names(p, catalog) + ')(?=$|[^\\p{L}\\p{N}])',
        'u',
      ).test(norm(value)),
    )
  )
    choices.clear();
  let resolvedChoice = false;
  for (const [code, quantity] of [...choices]) {
    if (resolvedChoice || !previousChoices.has(code) || newChoices.has(code)) continue;
    const options = familyProducts(String.fromCodePoint(parseInt(code, 16)));
    const selected = (options.length ? options : catalog).filter((p) =>
      new RegExp(
        '(?:^|[^\\p{L}\\p{N}])(?:' + names(p, catalog) + ')(?=$|[^\\p{L}\\p{N}])',
        'u',
      ).test(norm(value)),
    );
    if (selected.length === 1 && (choices.size === 1 || options.length > 0)) {
      if (!new RegExp('\\b(?:' + amount + ')\\s').test(norm(value)))
        value = value.replace(
          new RegExp('(?:' + names(selected[0], catalog) + ')', 'iu'),
          quantity + ' ' + clean(selected[0].name),
        );
      choices.delete(code);
      resolvedChoice = true;
    }
  }
  const markers = [...choices].map(([code, quantity]) => 'emojiChoice:' + code + ':' + quantity);
  const context = markers.length
    ? {
        ...(pending ?? empty()),
        missingFields: [
          ...(pending?.missingFields.filter((f) => !f.startsWith('emojiChoice:')) ?? []),
          ...markers,
        ],
      }
    : pending;
  const output = collectTextOrder(value, catalog, context);
  if (output.requiresHuman) return output;
  if (output.items.some((i) => !catalog.some((p) => p.id.toLowerCase() === i.productId)))
    return handoff('unknown_product');
  if (!inferred && !waiting && !markers.length) return output;
  output.reason = 'collecting_order';
  const confirmation = pending?.missingFields.includes('resumeConfirmation')
    ? 'resumeConfirmation'
    : 'emojiConfirmation';
  output.missingFields = [
    ...output.missingFields.filter(
      (f) => !confirmationFields.includes(f) && !f.startsWith('emojiChoice:'),
    ),
    ...markers,
    confirmation,
  ];
  const lines = output.items.map(
    (i) =>
      '• ' +
      i.quantity +
      ' x ' +
      clean(catalog.find((p) => p.id.toLowerCase() === i.productId)!.name),
  );
  for (const field of output.missingFields.filter((f) => f.startsWith('quantity:')))
    lines.push(
      '• ' +
        clean(catalog.find((p) => p.id.toLowerCase() === field.slice(9))?.name ?? 'Producto') +
        ' — cantidad por indicar',
    );
  const questions = [...choices].map(([code, quantity]) => {
    const symbol = String.fromCodePoint(parseInt(code, 16));
    const options = familyProducts(symbol);
    return options.length
      ? 'Para ' +
          quantity +
          ' ' +
          symbol +
          ', ¿qué producto quieres?\n' +
          options.map((p) => '• ' + clean(p.name) + (p.available ? '' : ' — agotado')).join('\n')
      : 'No encuentro un producto inequívoco para ' +
          symbol +
          '. Indica su nombre en la carta y la cantidad.';
  });
  if (output.missingFields.some((f) => f.startsWith('quantity:')))
    questions.push('Indica la cantidad total de cada producto pendiente.');
  if (output.missingFields.includes('deliveryMode'))
    questions.push('¿Lo quieres para retiro o delivery?');
  if (output.missingFields.includes('deliveryAddress'))
    questions.push('¿Cuál es la dirección completa? Puedes responder «delivery a ...».');
  const total = output.items.reduce(
    (sum, i) =>
      sum + i.quantity * catalog.find((p) => p.id.toLowerCase() === i.productId)!.priceClp,
    0,
  );
  output.replyDraft = (
    'Interpreté tu pedido así:\n\n' +
    (lines.join('\n') || 'Necesito identificar los productos de los emojis.') +
    (lines.length
      ? '\n\nTotal de productos identificados: $' +
        new Intl.NumberFormat('es-CL').format(total) +
        ' CLP'
      : '') +
    (output.deliveryMode
      ? '\nModalidad: ' + (output.deliveryMode === 'retiro' ? 'Retiro en el local' : 'Delivery')
      : '') +
    (output.deliveryAddress ? '\nDirección: ' + output.deliveryAddress : '') +
    '\n\n' +
    (questions.length
      ? questions.join('\n\n')
      : '¿Es correcto? Responde «sí, confirmo» para crear el borrador, o «no» para corregirlo.') +
    '\n\nTodavía no se ha creado el pedido. El equipo confirmará disponibilidad y entrega.'
  ).slice(0, 4000);
  return output;
}
