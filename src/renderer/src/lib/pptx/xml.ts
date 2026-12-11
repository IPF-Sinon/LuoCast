/**
 * Small XML helpers over the browser's DOMParser.
 *
 * OOXML is namespaced, and the renderer only ever needs child lookups by local
 * name. Using local names keeps the parser readable and immune to the prefix a
 * producer happened to choose (p:, a:, or none at all).
 */

export function parseXml(text: string): Document | null {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) return null
  return doc
}

/**
 * Collapse mc:AlternateContent to the one branch this renderer can draw.
 *
 * A producer wraps two renderings of the same shape — a Choice with something only PowerPoint
 * understands, and a Fallback with a picture of it. The library reads the fallback picture,
 * but our own XML scans (highlights, table fills) walked BOTH branches, so the same shape was
 * indexed twice under one id and a highlight could be matched to the wrong copy.
 *
 * The rule is stated rather than inferred: take the Choice, and if it is one of the branches
 * we cannot render, take the Fallback instead. Anything else keeps the Fallback, which is the
 * branch every producer is required to supply.
 */
export function resolveAlternateContent(root: Document): void {
  // Repeated until no AlternateContent is left: a fallback can itself be wrapped.
  for (let pass = 0; pass < 8; pass++) {
    const wrappers = descendants(root.documentElement, 'AlternateContent')
    if (wrappers.length === 0) return
    for (const wrapper of wrappers) {
      const choice = child(wrapper, 'Choice')
      const fallback = child(wrapper, 'Fallback')
      const chosen = choice && isRenderableChoice(choice) ? choice : fallback ?? choice
      if (!chosen) continue
      const parent = wrapper.parentNode
      if (!parent) continue
      // Move the chosen branch's children up into the wrapper's place, so id lookups see
      // exactly one copy of the shape.
      while (chosen.firstChild) parent.insertBefore(chosen.firstChild, wrapper)
      parent.removeChild(wrapper)
    }
  }
}

/**
 * Whether a Choice branch is something this renderer can draw.
 *
 * The one branch we cannot draw in practice is Office Math: a Choice carrying oMath is a
 * formula the library does not lay out, and its Fallback is the picture of that formula.
 */
function isRenderableChoice(choice: Element): boolean {
  return descendants(choice, 'oMath').length === 0 && descendants(choice, 'oMathPara').length === 0
}

/** Local name of an element or attribute, without its namespace prefix. */
export function localName(node: { localName?: string | null; nodeName: string }): string {
  if (node.localName) return node.localName
  const name = node.nodeName
  const colon = name.indexOf(':')
  return colon >= 0 ? name.slice(colon + 1) : name
}

/** Direct children with the given local name. */
export function children(node: Element | Document | null, name: string): Element[] {
  if (!node) return []
  const out: Element[] = []
  const list = node.childNodes
  for (let i = 0; i < list.length; i++) {
    const child = list[i]
    if (child.nodeType === 1 && localName(child as Element) === name) out.push(child as Element)
  }
  return out
}

/** First direct child with the given local name. */
export function child(node: Element | Document | null, name: string): Element | null {
  return children(node, name)[0] ?? null
}

/** All descendants with the given local name. */
export function descendants(node: Element | Document | null, name: string): Element[] {
  if (!node) return []
  const out: Element[] = []
  const walk = (current: Element): void => {
    const list = current.childNodes
    for (let i = 0; i < list.length; i++) {
      const next = list[i]
      if (next.nodeType !== 1) continue
      const el = next as Element
      if (localName(el) === name) out.push(el)
      walk(el)
    }
  }
  if (node.nodeType === 9) {
    const root = (node as Document).documentElement
    if (root) {
      if (localName(root) === name) out.push(root)
      walk(root)
    }
  } else {
    walk(node as Element)
  }
  return out
}

/** Attribute by local name, ignoring the prefix. */
export function attr(node: Element | null, name: string): string | null {
  if (!node) return null
  const direct = node.getAttribute(name)
  if (direct !== null) return direct
  const attrs = node.attributes
  for (let i = 0; i < attrs.length; i++) {
    const item = attrs[i]
    if (localName(item) === name) return item.value
  }
  return null
}

export function attrNum(node: Element | null, name: string, fallback = 0): number {
  const raw = attr(node, name)
  if (raw === null) return fallback
  const value = Number(raw)
  return Number.isFinite(value) ? value : fallback
}

export function attrBool(node: Element | null, name: string, fallback = false): boolean {
  const raw = attr(node, name)
  if (raw === null) return fallback
  return raw === '1' || raw.toLowerCase() === 'true'
}

/** First descendant with the given local name. */
export function first(node: Element | null, name: string): Element | null {
  if (!node) return null
  const list = node.getElementsByTagName('*')
  for (let i = 0; i < list.length; i++) {
    if (localName(list[i]) === name) return list[i]
  }
  return null
}

/** Text content of the first descendant with the given local name. */
export function text(node: Element | null, name: string): string | null {
  const el = first(node, name)
  return el ? el.textContent : null
}
