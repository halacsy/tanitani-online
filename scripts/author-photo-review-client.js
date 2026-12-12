/* Standalone browser script, embedded into the portable review HTML. */
(() => {
  const { rows, decisions: baseline, selectionMethods: baselineMethods = {}, media, dataset } = window.reviewData
  const decisions = Object.assign(Object.create(null), baseline)
  const selectionMethods = Object.assign(Object.create(null), baselineMethods)
  const methodLabels = {
    'closer-portrait': 'A közelebbi portrét választottuk a kivágás alapján.',
    'newest-file': 'Az újabb fájlt választottuk az eredeti médiakatalógus feltöltési dátuma alapján.',
    'latest-source': 'A fájlok dátuma hiányos; a később először megjelent képet választottuk a forráscikkek dátuma alapján.',
    undated: 'Nincs összehasonlítható dátum; a választás fájlnév szerinti sorrend alapján történt. Ellenőrzést kér.',
    'only-candidate': 'Egyetlen elérhető, névvel jelölt képjelöltet találtunk.',
    editorial: 'Szerkesztői választás.',
  }
  const $ = id => document.getElementById(id)
  const site = ['http:', 'https:'].includes(window.location?.protocol) ? window.location.origin : 'https://www.tani-tani.info'
  const cards = []
  const storageKey = `tanitani-author-photos-${dataset}`
  const normalize = value => value.normalize('NFKC').toLocaleLowerCase('hu')
  const notice = message => { $('notice').textContent = message }
  const selected = row => Object.hasOwn(decisions, row.slug) ? decisions[row.slug] : row.photo
  const method = row => Object.hasOwn(decisions, row.slug) ? selectionMethods[row.slug] ?? 'editorial' : row.selectionMethod
  const date = timestamp => timestamp > 0 ? new Date(timestamp * 1000).toISOString().slice(0, 10) : 'nincs adat'

  function element(tag, text, parent, className) {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    if (className) node.className = className
    if (parent) parent.append(node)
    return node
  }
  function link(text, route, parent) {
    const anchor = element('a', text, parent)
    anchor.href = `${site}${route}`
    anchor.target = '_blank'
    anchor.rel = 'noopener noreferrer'
  }
  function validate(value) {
    if (value?.version !== 1 || !value.decisions || typeof value.decisions !== 'object' || Array.isArray(value.decisions)) throw new Error('Érvénytelen döntésfájl.')
    for (const [slug, src] of Object.entries(value.decisions)) {
      const row = rows.find(row => row.slug === slug)
      if (!row || (src !== null && !row.candidates.some(candidate => candidate.src === src && candidate.available))) throw new Error(`Ismeretlen szerző vagy nem választható kép: ${slug}`)
    }
    const methods = value.selectionMethods ?? {}
    if (!methods || typeof methods !== 'object' || Array.isArray(methods)) throw new Error('Érvénytelen választási indokok.')
    for (const [slug, choiceMethod] of Object.entries(methods)) {
      if (!Object.hasOwn(value.decisions, slug) || !value.decisions[slug] || !['closer-portrait', 'newest-file', 'latest-source', 'undated'].includes(choiceMethod)) throw new Error(`Érvénytelen választási indok: ${slug}`)
    }
    return { decisions: value.decisions, selectionMethods: methods }
  }
  function mergeChoices(value) {
    const imported = validate(value)
    for (const slug of Object.keys(imported.decisions)) delete selectionMethods[slug]
    Object.assign(decisions, imported.decisions)
    Object.assign(selectionMethods, imported.selectionMethods)
  }
  function documentData() {
    return { version: 1, dataset, decisions, selectionMethods }
  }
  function save() {
    refresh()
    try {
      localStorage.setItem(storageKey, JSON.stringify(documentData()))
      notice('A választást ebben a böngészőben megőriztük. Átadáshoz töltsd le a döntéseket.')
    } catch { notice('A böngésző nem tudja megőrizni a választást. Mentéshez töltsd le a döntéseket!') }
  }
  function choose(row, src) {
    decisions[row.slug] = src
    delete selectionMethods[row.slug]
    save()
  }
  function sources(candidate, parent) {
    element('p', `Feltöltés a médiakatalógusban: ${date(candidate.createdAt)}`, parent, 'path')
    if (candidate.editorial) element('p', 'Meglévő szerkesztői képbeállítás.', parent)
    if (candidate.sources.length) {
      const details = element('details', '', parent, 'sources')
      element('summary', `Forráscikkek (${candidate.sources.length})`, details)
      for (const source of candidate.sources) {
        const paragraph = element('p', '', details)
        link(source.title, `/cikkek/${encodeURIComponent(source.slug)}`, paragraph)
        if (source.credit) element('p', source.credit, details, 'path')
      }
    }
    for (const variant of candidate.nameVariants ?? []) {
      const paragraph = element('p', `Eltérő képleírás a forrásban: „${variant.label}”. `, parent, 'warning')
      link('Forrás ellenőrzése', `/cikkek/${encodeURIComponent(variant.slug)}`, paragraph)
    }
  }
  try {
    const stored = localStorage.getItem(storageKey)
    if (stored) { mergeChoices(JSON.parse(stored)); notice('A korábbi választásokat visszatöltöttük ebből a böngészőből.') }
  } catch { notice('A helyi mentés nem tölthető be. Korábbi JSON-fájlból továbbra is folytathatod.') }

  for (const row of rows) {
    const card = element('section', '', $('authors'), 'card')
    const heading = element('h2', '', card)
    link(row.name, `/szerzok/${encodeURIComponent(row.slug)}`, heading)
    const badge = element('span', '', card, 'badge')
    const picked = element('div', '', card, 'picked')
    const reason = element('p', '', card, 'reason')
    if (row.candidates.some(candidate => candidate.nameVariants?.length)) {
      element('p', 'A forrásokban eltérő névalak is szerepel. Az érintett kép forrását az alternatívák között is ellenőrizd.', card, 'warning')
    }
    const alternatives = element('details', '', card, 'alternatives')
    const alternativeTitle = element('summary', '', alternatives)
    const choices = element('div', '', alternatives, 'candidates')
    const boxes = []
    function radioChoice(src, text, parent, available = true) {
      const label = element('label', '', parent, 'choice')
      const radio = element('input', '', label)
      radio.type = 'radio'
      radio.name = row.slug
      radio.value = src ?? ''
      radio.disabled = !available
      label.append(document.createTextNode(` ${text}`))
      radio.addEventListener('change', () => choose(row, src))
      return label
    }
    for (const candidate of row.candidates) {
      const box = element('div', '', choices, 'candidate')
      const label = radioChoice(candidate.src, candidate.available ? 'Ezt a képet választom' : 'A képfájl hiányzik', box, candidate.available)
      if (candidate.available) {
        const img = element('img', '', label)
        img.src = media[candidate.src]
        img.alt = row.name
        img.loading = 'lazy'
      }
      element('p', candidate.src, box, 'path')
      sources(candidate, box)
      boxes.push({ candidate, box })
    }
    radioChoice(null, 'Maradjon monogram', card)
    const noAlternatives = element('p', 'Nincs másik képjelölt.', card, 'path')
    cards.push({ row, card, badge, picked, reason, alternatives, alternativeTitle, noAlternatives, boxes, rendered: undefined })
  }

  function refresh() {
    let withPhoto = 0
    for (const entry of cards) {
      const { row, card, badge, picked, reason, alternatives, alternativeTitle, noAlternatives, boxes } = entry
      const photo = selected(row)
      if (photo) withPhoto++
      const choiceMethod = method(row)
      badge.textContent = photo ? choiceMethod === 'editorial' ? 'Szerkesztői választás' : 'Van kiválasztott portré' : row.candidates.some(candidate => candidate.available) ? 'Monogramot választottunk' : 'Nem találtunk portrét'
      reason.textContent = photo ? methodLabels[choiceMethod] ?? 'Kiválasztott kép.' : row.candidates.length ? 'Jelenleg nincs kiválasztott, használható portré.' : 'A meglévő forrásokban nem találtunk névvel igazolt, elérhető portrét.'
      for (const radio of card.querySelectorAll('input[type=radio]')) radio.checked = radio.value === (photo ?? '')
      if (entry.rendered !== photo) {
        picked.replaceChildren()
        const candidate = row.candidates.find(candidate => candidate.src === photo)
        if (candidate) {
          const image = element('img', '', picked, 'selected-photo')
          image.src = media[photo]
          image.alt = row.name
          image.loading = 'lazy'
          const info = element('div', '', picked)
          element('p', 'Kiválasztott portré', info, 'selected-title')
          element('p', photo, info, 'path')
          sources(candidate, info)
          const approve = element('button', 'Ezt jóváhagyom', info)
          approve.type = 'button'
          approve.addEventListener('click', () => choose(row, photo))
        }
        entry.rendered = photo
      }
      for (const { candidate, box } of boxes) box.hidden = candidate.src === photo
      const count = boxes.filter(({ box }) => !box.hidden).length
      alternatives.hidden = count === 0
      noAlternatives.hidden = count > 0 || !photo
      alternativeTitle.textContent = `Alternatívák (${count}) – képek és források`
    }
    $('with-photo').textContent = `Van portré: ${withPhoto}`
    $('without-photo').textContent = `Nincs portré: ${rows.length - withPhoto}`
    $('summary').textContent = `${rows.length} szerző · ${withPhoto} kiválasztott portré · ${rows.length - withPhoto} portré nélkül · ${rows.filter(row => row.candidates.length > 1).length} szerzőnél több képjelölt`
    filter()
  }
  function filter() {
    const query = normalize($('search').value.trim())
    const status = $('filter').value
    let count = 0
    for (const { row, card } of cards) {
      const photo = selected(row)
      const matches = status === 'all' || (status === 'has-photo' && photo) || (status === 'no-photo' && !photo) || (status === 'multiple' && row.candidates.length > 1) || (status === 'automatic' && photo && method(row) === 'only-candidate') || (status === 'suggested' && photo && method(row) !== 'only-candidate' && method(row) !== 'editorial') || (status === 'reviewed' && photo && method(row) === 'editorial')
      card.hidden = !normalize(row.name).includes(query) || !matches
      if (!card.hidden) count++
    }
    $('visible-count').textContent = `${count} szerző látható`
  }
  $('search').addEventListener('input', filter)
  $('filter').addEventListener('change', filter)
  for (const [id, value] of [['with-photo', 'has-photo'], ['without-photo', 'no-photo']]) {
    $(id).addEventListener('click', () => { $('filter').querySelector(`option[value="${value}"]`).selected = true; filter() })
  }
  refresh()
  $('download').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(documentData(), null, 2) + '\n'], { type: 'application/json' })
    const href = URL.createObjectURL(blob)
    const anchor = element('a', '', document.body)
    anchor.href = href
    anchor.download = 'szerzoi-portrek-dontesek.json'
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(href), 1000)
    notice('A döntésfájl letöltése elindult. Add vissza a projekt gondozójának.')
  })
  $('load').addEventListener('click', () => $('import').click())
  $('import').addEventListener('change', async event => {
    const input = event.currentTarget
    try {
      const file = input.files[0]
      if (!file) return
      mergeChoices(JSON.parse(await file.text()))
      save()
    } catch (error) { notice(error.message) }
    finally { input.value = '' }
  })
})()
