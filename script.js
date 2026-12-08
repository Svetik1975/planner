(function (root) {
  'use strict';
  const KEY = 'report-planner-v1';
  const DAY = 86400000;
  function parse(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) throw new Error('Укажите корректную дату');
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(0);
    date.setUTCFullYear(y, m - 1, d); date.setUTCHours(0, 0, 0, 0);
    if (y < 1 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) throw new Error('Укажите корректную дату');
    return date;
  }
  function format(date) {
    const y = date.getUTCFullYear();
    if (y < 1 || y > 9999 || !Number.isFinite(date.getTime())) throw new Error('Дата за пределами поддерживаемого диапазона');
    return `${String(y).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  }
  function limit(date) {
    const result = new Date(date.getTime());
    const month = result.getUTCMonth();
    result.setUTCFullYear(result.getUTCFullYear() + 10);
    if (result.getUTCMonth() !== month) result.setUTCDate(0);
    return result.getTime();
  }
  function working(date, exceptions) {
    const key = format(date);
    if (Object.prototype.hasOwnProperty.call(exceptions, key)) return exceptions[key];
    return date.getUTCDay() !== 0 && date.getUTCDay() !== 6;
  }
  function calculate(rule, previous, exceptions = {}) {
    if (!rule || !['fixed', 'relative'].includes(rule.type)) throw new Error('Укажите правило срока');
    let date = parse(rule.type === 'fixed' ? rule.date : (previous || rule.from));
    const end = limit(date);
    if (rule.type === 'relative') {
      if (!Number.isSafeInteger(rule.days) || rule.days < 1 || !['working', 'calendar'].includes(rule.dayType)) throw new Error('Укажите положительное целое число дней и вид дней');
      let left = rule.days;
      while (left > 0) {
        date = new Date(date.getTime() + DAY);
        if (date.getTime() > end) throw new Error('Не удалось рассчитать срок в пределах десяти лет');
        if (rule.dayType === 'calendar' || working(date, exceptions)) left--;
      }
    }
    while (!working(date, exceptions)) {
      date = new Date(date.getTime() + DAY);
      if (date.getTime() > end) throw new Error('Не удалось перенести срок в пределах десяти лет');
    }
    return format(date);
  }
  function chain(rules, exceptions = {}) {
    let previous;
    return rules.map(rule => (previous = calculate(rule, previous, exceptions)));
  }
  // Действующие записи хранят наборы правил; черновики не блокируют календарь.
  function updateCalendar(state, exceptions, activeYear = state.workingYear) {
    const affected = [];
    const records = state.records.map(record => {
      if (record.draft || (activeYear && record.year !== undefined && record.year !== activeYear)) return record;
      try {
        return {...record, deadlines: record.deadlines.map(deadline => ({...deadline, dates: chain(deadline.rules, exceptions)}))};
      } catch (_) { affected.push(record.name); return record; }
    });
    if (affected.length) throw new Error('Изменение календаря невозможно. Не удалось рассчитать сроки: ' + affected.join(', '));
    return {...state, exceptions, records};
  }
  function prepareRecord(record, exceptions, year) {
    const name = (record.name || '').trim();
    if (!name) throw new Error('Укажите наименование субсидии');
    if (!Array.isArray(record.deadlines) || !record.deadlines.length) throw new Error('Добавьте хотя бы один срок представления');
    const deadlines = record.deadlines.map(deadline => {
      if (!deadline.name || !deadline.name.trim()) throw new Error('Укажите название каждого срока');
      if (!Array.isArray(deadline.rules) || ![1, 4].includes(deadline.rules.length)) throw new Error('Заполните правила срока и всех выбранных этапов');
      const rules = deadline.rules.map((rule, index) => {
        const copy = {...rule};
        if (index === 0 && copy.type === 'relative' && copy.source === 'year') copy.from = `${year}-01-01`;
        return copy;
      });
      return {...deadline, name: deadline.name.trim(), rules, dates: chain(rules, exceptions), completed: rules.map((_, i) => Boolean(deadline.completed && deadline.completed[i]))};
    });
    return {...record, name, year, draft: false, deadlines};
  }
  function copyRecord(record) {
    return {...record, deadlines: record.deadlines.map(deadline => ({...deadline, rules: deadline.rules.map(rule => ({...rule})), dates: [...deadline.dates], completed: deadline.rules.map(() => false)}))};
  }
  const STAGES = ['Представление', 'Проверка', 'Решение', 'Уведомление'];
  function eventsFor(record) {
    if (record.draft) return [];
    return record.deadlines.flatMap((deadline, deadlineIndex) => (deadline.dates || []).map((date, stageIndex) => ({
      date, name: record.name, deadline: deadline.name, stage: STAGES[stageIndex], deadlineIndex, stageIndex,
      completed: Boolean(deadline.completed && deadline.completed[stageIndex])
    })));
  }
  function pendingEvents(records, year, today) {
    const end = format(new Date(parse(today).getTime() + 7 * DAY));
    return records.filter(record => record.year === undefined || record.year === year)
      .flatMap(eventsFor).filter(event => !event.completed && event.date <= end)
      .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, 'ru') || a.stage.localeCompare(b.stage, 'ru') || a.deadline.localeCompare(b.deadline, 'ru'));
  }
  function nearest(record) {
    if (record.draft) return {draft: true};
    const events = eventsFor(record).filter(event => !event.completed).sort((a, b) => a.date.localeCompare(b.date));
    return events.length ? {date: events[0].date, events: events.filter(event => event.date === events[0].date)} : null;
  }
  function matches(record, query) {
    const needle = query.trim().toLocaleLowerCase('ru');
    return !needle || [record.name, record.reportForm, record.documents, ...record.deadlines.map(item => item.documents)]
      .some(value => (value || '').toLocaleLowerCase('ru').includes(needle));
  }
  function rollover(state, sourceYear, targetYear) {
    if (!Number.isInteger(sourceYear) || !Number.isInteger(targetYear) || sourceYear >= targetYear) throw new Error('Некорректный год переноса');
    if (state.workingYear === targetYear) throw new Error('Перенос на текущий год уже выполнен');
    const source = state.records.filter(record => record.year === sourceYear);
    if (!source.length) throw new Error('Нет записей для переноса');
    const copies = source.map(record => {
      const copy = {...record, year: targetYear, draft: false, deadlines: record.deadlines.map(deadline => {
        const rules = deadline.rules.map(rule => {
          const item = {...rule};
          if (item.type === 'fixed' && item.date) {
            const adjusted = String(Number(item.date.slice(0, 4)) + targetYear - sourceYear).padStart(4, '0') + item.date.slice(4);
            try { parse(adjusted); item.date = adjusted; } catch (_) { item.date = ''; }
          }
          if (item.type === 'relative' && item.source === 'date') item.from = '';
          if (item.type === 'relative' && item.source === 'year') item.from = `${targetYear}-01-01`;
          return item;
        });
        return {...deadline, rules, dates: [], completed: rules.map(() => false)};
      })};
      try { return prepareRecord(copy, state.exceptions, targetYear); }
      catch (_) { return {...copy, draft: true}; }
    });
    return {...state, workingYear: targetYear, records: [...state.records, ...copies]};
  }
  function validateBackup(backup) {
    const invalid = () => { throw new Error('Некорректный или неподдерживаемый файл резервной копии'); };
    if (!backup || backup.version !== 1 || !backup.data || typeof backup.data !== 'object' || Array.isArray(backup.data)) invalid();
    const data = backup.data;
    if (!data.exceptions || typeof data.exceptions !== 'object' || Array.isArray(data.exceptions) || !Array.isArray(data.records)) invalid();
    if (data.workingYear !== undefined && (!Number.isInteger(data.workingYear) || data.workingYear < 1 || data.workingYear > 9999)) invalid();
    for (const [date, value] of Object.entries(data.exceptions)) { try { parse(date); } catch (_) { invalid(); } if (typeof value !== 'boolean') invalid(); }
    for (const record of data.records) {
      if (!record || typeof record !== 'object' || typeof record.name !== 'string' || !record.name.trim() || !Array.isArray(record.deadlines) || !record.deadlines.length) invalid();
      if (record.year !== undefined && (!Number.isInteger(record.year) || record.year < 1 || record.year > 9999)) invalid();
      if (record.draft !== undefined && typeof record.draft !== 'boolean') invalid();
      for (const key of ['reportForm', 'documents', 'law']) if (record[key] !== undefined && typeof record[key] !== 'string') invalid();
      for (const deadline of record.deadlines) {
        if (!deadline || typeof deadline.name !== 'string' || !deadline.name.trim() || !Array.isArray(deadline.rules) || ![1, 4].includes(deadline.rules.length)) invalid();
        if (deadline.documents !== undefined && typeof deadline.documents !== 'string') invalid();
        if (!Array.isArray(deadline.dates) || (!record.draft && deadline.dates.length !== deadline.rules.length) || (record.draft && ![0, deadline.rules.length].includes(deadline.dates.length))) invalid();
        if (!Array.isArray(deadline.completed) || deadline.completed.length !== deadline.rules.length || deadline.completed.some(value => typeof value !== 'boolean')) invalid();
        for (const date of deadline.dates) { try { parse(date); } catch (_) { invalid(); } }
        deadline.rules.forEach((rule, index) => {
          if (!rule || !['fixed', 'relative'].includes(rule.type)) invalid();
          if (rule.type === 'fixed') {
            if (!record.draft || rule.date) { try { parse(rule.date); } catch (_) { invalid(); } }
            else if (rule.date !== '') invalid();
          } else {
            if (!Number.isSafeInteger(rule.days) || rule.days < 1 || !['working', 'calendar'].includes(rule.dayType)) invalid();
            if (index === 0) {
              if (rule.source !== undefined && !['year', 'date'].includes(rule.source)) invalid();
              if (!record.draft || rule.from) { try { parse(rule.from); } catch (_) { invalid(); } }
              else if (rule.from !== '') invalid();
            }
          }
        });
      }
      if (!record.draft && (record.year === undefined || record.year === new Date().getFullYear())) {
        let calculated;
        try { calculated = prepareRecord(record, data.exceptions, record.year || data.workingYear || new Date().getFullYear()); } catch (_) { invalid(); }
        if (calculated.deadlines.some((item, i) => item.dates.some((date, j) => date !== record.deadlines[i].dates[j]))) invalid();
      }
    }
    return data;
  }
  async function readDocx(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length > 20 * 1024 * 1024 || bytes.length < 22) throw new Error('Файл слишком велик или не является документом DOCX');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { end = i; break; }
    }
    if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('Не удалось прочитать архив DOCX');
    const count = view.getUint16(end + 10, true), start = view.getUint32(end + 16, true), directorySize = view.getUint32(end + 12, true);
    if (count === 65535 || start + directorySize > end) throw new Error('Неподдерживаемый архив DOCX');
    let pos = start, found = null;
    for (let i = 0; i < count; i++) {
      if (pos + 46 > end || view.getUint32(pos, true) !== 0x02014b50) throw new Error('Повреждённый архив DOCX');
      const nameLength = view.getUint16(pos + 28, true), extra = view.getUint16(pos + 30, true), comment = view.getUint16(pos + 32, true);
      if (pos + 46 + nameLength + extra + comment > end) throw new Error('Повреждённый архив DOCX');
      const name = new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
      if (name === 'word/document.xml') {
        if (found) throw new Error('В документе несколько основных частей');
        found = {flags: view.getUint16(pos + 8, true), method: view.getUint16(pos + 10, true), crc: view.getUint32(pos + 16, true), compressed: view.getUint32(pos + 20, true), size: view.getUint32(pos + 24, true), offset: view.getUint32(pos + 42, true)};
      }
      pos += 46 + nameLength + extra + comment;
    }
    if (!found || found.flags & 1 || ![0, 8].includes(found.method) || found.size > 10 * 1024 * 1024) throw new Error('Документ защищён или имеет неподдерживаемый формат');
    const offset = found.offset;
    if (offset + 30 > start || view.getUint32(offset, true) !== 0x04034b50) throw new Error('Повреждённый документ DOCX');
    const dataStart = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    if (dataStart + found.compressed > start) throw new Error('Повреждённый документ DOCX');
    let xmlBytes = bytes.slice(dataStart, dataStart + found.compressed);
    if (found.method === 8) {
      let reader;
      try { reader = new Blob([xmlBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(); }
      catch (_) { throw new Error('Этот браузер не поддерживает чтение DOCX; обновите браузер'); }
      const chunks = []; let length = 0;
      try {
        while (true) {
          const chunk = await reader.read(); if (chunk.done) break;
          length += chunk.value.length;
          if (length > 10 * 1024 * 1024 || length > found.size) { await reader.cancel(); throw new Error('Слишком большой документ'); }
          chunks.push(chunk.value);
        }
      } catch (_) { throw new Error('Не удалось распаковать DOCX'); }
      xmlBytes = new Uint8Array(length); let at = 0;
      for (const chunk of chunks) { xmlBytes.set(chunk, at); at += chunk.length; }
    }
    if (xmlBytes.length !== found.size) throw new Error('Повреждённый документ DOCX');
    let crc = 0xffffffff;
    for (const byte of xmlBytes) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
    if (((crc ^ 0xffffffff) >>> 0) !== found.crc) throw new Error('Повреждённый документ DOCX');
    return new TextDecoder('utf-8', {fatal: true}).decode(xmlBytes);
  }
  function docxParagraphs(xml, Parser = globalThis.DOMParser) {
    if (!Parser || /<!DOCTYPE/i.test(xml)) throw new Error('Не удалось прочитать текст документа');
    const document = new Parser().parseFromString(xml, 'application/xml');
    if (document.querySelector('parsererror') || document.documentElement.localName !== 'document') throw new Error('Повреждённое содержимое документа');
    const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const paragraphs = Array.from(document.getElementsByTagNameNS(ns, 'p')).map(paragraph => {
      function collect(node) {
        if (node.nodeType !== 1) return '';
        if (node.namespaceURI === ns && node.localName === 't') return node.textContent;
        if (node.namespaceURI === ns && ['tab', 'br', 'cr'].includes(node.localName)) return ' ';
        if (node.namespaceURI === ns && ['del', 'moveFrom'].includes(node.localName)) return '';
        return Array.from(node.childNodes).map(collect).join('');
      }
      return collect(paragraph).replace(/\s+/g, ' ').trim();
    }).filter(Boolean);
    if (!paragraphs.length) throw new Error('В документе не найден текст. Изображения и сканы не распознаются.');
    return paragraphs;
  }
  function findDocxSuggestions(paragraphs) {
    const suggestions = [];
    const add = (kind, value, source, date) => { if (!suggestions.some(item => item.kind === kind && item.value === value && item.date === date)) suggestions.push({kind, value, source, date}); };
    for (const source of paragraphs) {
      let match = source.match(/наименование\s+субсидии\s*[:—–-]\s*(.+)/i);
      if (match && !suggestions.some(item => item.kind === 'name')) add('name', match[1].trim(), source);
      match = source.match(/форма\s+отч[её]та\s*[:—–-]\s*(.+)/i);
      if (match && !suggestions.some(item => item.kind === 'reportForm')) add('reportForm', match[1].trim(), source);
      if (/перечень\s+(?:необходимых\s+)?документов/i.test(source)) add('documents', source, source);
      if (/(?:постановление|приказ|закон)\s+(?:от\s+)?\d{1,2}[.\/]\d{1,2}[.\/]\d{4}[^.!?]{0,100}№/i.test(source)) add('law', source, source);
      if (/представ(?:ить|ляет|ление|ляются|ляется)[^.!?]{0,250}отч[её]т/i.test(source)) {
        const dates = [...source.matchAll(/(?:не\s+позднее|до)\s+(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})/gi)];
        if (dates.length === 1) {
          const date = `${dates[0][3]}-${dates[0][2].padStart(2, '0')}-${dates[0][1].padStart(2, '0')}`;
          try { parse(date); add('deadline', 'Отчёт', source, date); } catch (_) { /* Дата не подходит: оставляем на проверку. */ }
        }
      }
    }
    return suggestions.slice(0, 30);
  }
  const api = {parse, calculate, chain, updateCalendar, prepareRecord, copyRecord, eventsFor, pendingEvents, nearest, matches, rollover, validateBackup, readDocx, docxParagraphs, findDocxSuggestions, KEY};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;
  const doc = root.document;
  const form = doc.getElementById('exception-form');
  const dateInput = doc.getElementById('exception-date');
  const typeInput = doc.getElementById('exception-type');
  const list = doc.getElementById('exceptions');
  const message = doc.getElementById('message');
  let editing = null;
  let state;
  try {
    const saved = root.localStorage.getItem(KEY);
    state = saved ? JSON.parse(saved) : {exceptions: {}, records: []};
    if (!state || !state.exceptions || !Array.isArray(state.records)) throw new Error();
  } catch (_) {
    message.textContent = 'Не удалось прочитать сохранённые данные. Изменения отключены, чтобы не потерять их.';
    form.querySelector('button').disabled = true;
    return;
  }
  function save(exceptions) {
    try {
      const next = updateCalendar(state, exceptions, new Date().getFullYear());
      root.localStorage.setItem(KEY, JSON.stringify(next));
      state = next; message.textContent = 'Изменения сохранены.'; render(); if (renderRecords) { renderRecords(); if (!recordForm.hidden) updatePreview(); } return true;
    } catch (error) { message.textContent = error.message || 'Не удалось сохранить изменения.'; return false; }
  }
  function render() {
    list.replaceChildren();
    const dates = Object.keys(state.exceptions).sort();
    if (!dates.length) { const li = doc.createElement('li'); li.textContent = 'Исключений пока нет.'; list.append(li); return; }
    dates.forEach(date => {
      const li = doc.createElement('li');
      const label = doc.createElement('span'); label.textContent = date.split('-').reverse().join('.') + ' — ' + (state.exceptions[date] ? 'рабочий' : 'нерабочий');
      const edit = doc.createElement('button'); edit.type = 'button'; edit.textContent = 'Изменить';
      edit.addEventListener('click', () => { editing = date; dateInput.value = date; typeInput.value = String(state.exceptions[date]); dateInput.focus(); });
      const remove = doc.createElement('button'); remove.type = 'button'; remove.textContent = 'Удалить';
      remove.addEventListener('click', () => {
        if (!root.confirm('Удалить исключение ' + date.split('-').reverse().join('.') + '?')) return;
        const next = {...state.exceptions}; delete next[date];
        if (save(next) && editing === date) { editing = null; form.reset(); }
      });
      li.append(label, edit, remove); list.append(li);
    });
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    try { parse(dateInput.value); } catch (error) { message.textContent = error.message; return; }
    const date = dateInput.value;
    if (date !== editing && Object.prototype.hasOwnProperty.call(state.exceptions, date)) { message.textContent = 'Эта дата уже есть в списке.'; return; }
    const next = {...state.exceptions};
    if (editing && editing !== date) delete next[editing];
    next[date] = typeInput.value === 'true';
    if (save(next)) { editing = null; form.reset(); }
  });
  doc.getElementById('cancel-edit').addEventListener('click', () => { editing = null; form.reset(); message.textContent = ''; });
  let renderRecords = null;
  render();
  const recordForm = doc.getElementById('record-form');
  if (!recordForm) return;
  const year = new Date().getFullYear();
  doc.getElementById('year').textContent = String(year);
  const tbody = doc.getElementById('records');
  const deadlineList = doc.getElementById('deadline-list');
  const recordMessage = doc.getElementById('record-message');
  const preview = doc.getElementById('preview');
  const details = doc.getElementById('details');
  const search = doc.getElementById('search');
  const upcoming = doc.getElementById('upcoming');
  const rolloverPanel = doc.getElementById('rollover-panel');
  const backupMessage = doc.getElementById('backup-message');
  const docxInput = doc.getElementById('docx-file');
  const docxMessage = doc.getElementById('docx-message');
  const docxProposals = doc.getElementById('docx-proposals');
  const docxApply = doc.getElementById('docx-apply');
  const field = id => doc.getElementById(id);
  let recordIndex = null;
  let original = null;
  let detailsIndex = null;
  let detailChecks = [];
  let proposals = [];
  let documentRequest = 0;
  function button(text, action) {
    const el = doc.createElement('button'); el.type = 'button'; el.textContent = text; el.addEventListener('click', action); return el;
  }
  function writeState(next) {
    try { root.localStorage.setItem(KEY, JSON.stringify(next)); state = next; renderRecords(); return true; }
    catch (_) { recordMessage.textContent = 'Не удалось сохранить данные. Изменения не применены.'; return false; }
  }
  function dateLabel(value) { return value.split('-').reverse().join('.'); }
  function todayLocal() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  function sourceYear() {
    const candidates = state.records.map(record => record.year).filter(value => Number.isInteger(value) && value < year);
    return candidates.length ? Math.max(...candidates) : null;
  }
  function renderRollover() {
    const previous = sourceYear();
    rolloverPanel.hidden = !previous || state.workingYear === year;
    if (!rolloverPanel.hidden) field('rollover-description').textContent = `Можно создать записи ${year} года на основе ${previous} года. Прежние данные сохранятся для резервной копии; существующие записи текущего года останутся. Отметки в новых записях будут сброшены.`;
  }
  function renderUpcoming() {
    const today = todayLocal();
    const items = pendingEvents(state.records, year, today);
    upcoming.replaceChildren();
    if (!items.length) { const li = doc.createElement('li'); li.textContent = 'Нет просроченных или ближайших сроков.'; upcoming.append(li); return; }
    items.forEach(item => {
      const li = doc.createElement('li');
      const overdue = item.date < today;
      li.className = overdue ? 'overdue' : 'upcoming';
      li.textContent = `${overdue ? 'Просрочено' : 'Предстоит'}: ${dateLabel(item.date)} — ${item.name}, ${item.deadline}, ${item.stage}`;
      upcoming.append(li);
    });
  }
  function renderDetails() {
    details.replaceChildren();
    detailChecks = [];
    const record = detailsIndex === null ? null : state.records[detailsIndex];
    if (!record) { details.hidden = true; return; }
    details.hidden = false;
    const title = doc.createElement('h3'); title.textContent = record.name; details.append(title);
    [['Форма отчёта', record.reportForm], ['Документы', record.documents], ['НПА', record.law]].forEach(([label, value]) => {
      const p = doc.createElement('p'); p.textContent = label + ': ' + (value || 'не указано'); details.append(p);
    });
    if (record.draft) { const p = doc.createElement('p'); p.textContent = 'Требует настройки'; details.append(p); }
    if (!recordForm.hidden) { const p = doc.createElement('p'); p.textContent = 'Чтобы изменить отметки, сохраните или отмените редактирование записи.'; details.append(p); }
    record.deadlines.forEach((deadline, deadlineIndex) => {
      const group = doc.createElement('fieldset');
      const legend = doc.createElement('legend'); legend.textContent = deadline.name; group.append(legend);
      const docs = doc.createElement('p'); docs.textContent = 'Связанные документы: ' + (deadline.documents || 'не указаны'); group.append(docs);
      (deadline.dates || []).forEach((date, stageIndex) => {
        const label = doc.createElement('label');
        const check = doc.createElement('input'); check.type = 'checkbox';
        check.checked = Boolean(deadline.completed && deadline.completed[stageIndex]);
        check.disabled = !recordForm.hidden || Boolean(record.draft);
        check.addEventListener('change', () => {
          const records = state.records.map((item, ri) => ri !== detailsIndex ? item : {...item, deadlines: item.deadlines.map((d, di) => {
            if (di !== deadlineIndex) return d;
            const completed = d.dates.map((_, i) => i === stageIndex ? check.checked : Boolean(d.completed && d.completed[i]));
            return {...d, completed};
          })});
          if (writeState({...state, records})) {
            const current = detailChecks[deadlineIndex] && detailChecks[deadlineIndex][stageIndex];
            if (current) current.focus();
          } else check.checked = !check.checked;
        });
        const text = doc.createElement('span'); text.textContent = `${STAGES[stageIndex]} — ${dateLabel(date)} (выполнено)`;
        label.append(check, text); group.append(label);
        if (!detailChecks[deadlineIndex]) detailChecks[deadlineIndex] = [];
        detailChecks[deadlineIndex][stageIndex] = check;
      });
      details.append(group);
    });
    details.append(button('Закрыть подробности', () => { detailsIndex = null; renderDetails(); }));
  }
  renderRecords = function () {
    tbody.replaceChildren();
    state.records.forEach((record, index) => {
      if ((record.year !== undefined && record.year !== year) || !matches(record, search.value)) return;
      const tr = doc.createElement('tr');
      [record.name, record.reportForm || '', String(record.deadlines.length)].forEach(value => { const td = doc.createElement('td'); td.textContent = value; tr.append(td); });
      const nearestCell = doc.createElement('td');
      const next = nearest(record);
      nearestCell.textContent = !next ? 'Все выполнены' : next.draft ? 'Требует настройки' : dateLabel(next.date) + ' — ' + next.events.slice(0, 2).map(item => item.deadline + ': ' + item.stage).join(', ') + (next.events.length > 2 ? ` и ещё ${next.events.length - 2}` : '');
      tr.append(nearestCell);
      const actions = doc.createElement('td');
      actions.append(button('Подробности', () => { detailsIndex = index; renderDetails(); }), button('Изменить', () => openRecord(record, index)), button('Копировать', () => openRecord(copyRecord(record), null)), button('Удалить', () => {
        if (!root.confirm('Удалить субсидию «' + record.name + '»?' + (!recordForm.hidden ? '\nНесохранённые изменения открытой формы будут потеряны.' : ''))) return;
        if (writeState({...state, records: state.records.filter((_, i) => i !== index)})) { detailsIndex = null; recordForm.hidden = true; renderDetails(); recordMessage.textContent = 'Запись удалена.'; }
      }));
      tr.append(actions); tbody.append(tr);
    });
    renderUpcoming(); renderDetails(); renderRollover();
  };
  function ruleElement(rule, index) {
    const box = doc.createElement('fieldset'); box.className = 'rule';
    box.innerHTML = `<legend>${['Срок представления', 'Проверка', 'Решение', 'Уведомление'][index]}</legend>
      <label>Способ <select class="rule-type"><option value="fixed">Фиксированная дата</option><option value="relative">От исходной даты</option></select></label>
      <label class="fixed-fields">Дата <input class="rule-date" type="date"></label>
      <span class="relative-fields"><label>Количество дней <input class="rule-days" type="number" min="1" step="1"></label>
      <label>Вид дней <select class="rule-day-type"><option value="calendar">Календарные</option><option value="working">Рабочие</option></select></label>
      ${index === 0 ? '<label>Исходная дата <select class="rule-source"><option value="year">Начало текущего года</option><option value="date">Конкретная дата</option></select></label><label class="source-date-fields">Дата начала <input class="rule-from" type="date"></label>' : '<span>От предыдущего этапа</span>'}</span>`;
    const q = s => box.querySelector(s);
    q('.rule-type').value = rule.type || 'fixed'; q('.rule-date').value = rule.date || '';
    q('.rule-days').value = rule.days || ''; q('.rule-day-type').value = rule.dayType || 'calendar';
    if (index === 0) { q('.rule-source').value = rule.source || 'year'; q('.rule-from').value = rule.source === 'date' ? (rule.from || '') : ''; }
    syncRule(box); return box;
  }
  function syncRule(box) {
    const relative = box.querySelector('.rule-type').value === 'relative';
    box.querySelector('.fixed-fields').hidden = relative; box.querySelector('.relative-fields').hidden = !relative;
    const source = box.querySelector('.rule-source');
    if (source) box.querySelector('.source-date-fields').hidden = source.value !== 'date';
  }
  function deadlineElement(deadline = {}) {
    const box = doc.createElement('fieldset'); box.className = 'deadline';
    box.innerHTML = '<legend>Срок представления</legend><label>Название срока * <input class="deadline-name"></label><label>Связанные документы <textarea class="deadline-documents"></textarea></label><label><input type="checkbox" class="has-chain"> Добавить цепочку: проверка, решение, уведомление</label><div class="rules"></div><button type="button" class="remove-deadline">Удалить срок</button>';
    box.querySelector('.deadline-name').value = deadline.name || '';
    box.querySelector('.deadline-documents').value = deadline.documents || '';
    box.querySelector('.has-chain').checked = !!(deadline.rules && deadline.rules.length === 4);
    const rules = box.querySelector('.rules');
    for (let i = 0; i < 4; i++) rules.append(ruleElement((deadline.rules || [])[i] || {}, i));
    box._completed = deadline.completed ? [...deadline.completed] : [];
    function visibility() { Array.from(rules.children).forEach((rule, i) => { rule.hidden = i > 0 && !box.querySelector('.has-chain').checked; }); }
    box.querySelector('.has-chain').addEventListener('change', event => {
      if (!event.target.checked && !root.confirm('Убрать цепочку этапов этого срока?')) event.target.checked = true;
      visibility(); updatePreview();
    });
    box.querySelector('.remove-deadline').addEventListener('click', () => {
      if (!root.confirm('Удалить срок представления вместе с его цепочкой этапов?')) return;
      box.remove(); updatePreview();
    });
    visibility(); return box;
  }
  function readRule(box, index) {
    const q = s => box.querySelector(s);
    const type = q('.rule-type').value;
    if (type === 'fixed') return {type, date: q('.rule-date').value};
    const rule = {type, days: Number(q('.rule-days').value), dayType: q('.rule-day-type').value};
    if (index === 0) { rule.source = q('.rule-source').value; rule.from = rule.source === 'year' ? `${year}-01-01` : q('.rule-from').value; }
    return rule;
  }
  function readRecord() {
    return {...(original || {}), name: field('record-name').value, reportForm: field('record-form-name').value, documents: field('record-documents').value, law: field('record-law').value,
      deadlines: Array.from(deadlineList.children).map(box => {
        const count = box.querySelector('.has-chain').checked ? 4 : 1;
        return {name: box.querySelector('.deadline-name').value, documents: box.querySelector('.deadline-documents').value,
          rules: Array.from(box.querySelector('.rules').children).slice(0, count).map(readRule), completed: box._completed};
      })};
  }
  function updatePreview() {
    try {
      const record = prepareRecord(readRecord(), state.exceptions, year);
      preview.textContent = 'Предварительный расчёт: ' + record.deadlines.map(item => item.name + ': ' + item.dates.map(dateLabel).join(' → ')).join('; ');
    } catch (error) { preview.textContent = 'Для расчёта: ' + error.message; }
  }
  function openRecord(record, index) {
    if (!recordForm.hidden && !root.confirm('Открыть другую запись? Несохранённые изменения текущей формы будут потеряны.')) return false;
    recordIndex = index; original = record || null;
    field('form-title').textContent = index === null ? 'Новая субсидия' : 'Изменение субсидии';
    field('record-name').value = record ? record.name : '';
    field('record-form-name').value = record ? (record.reportForm || '') : '';
    field('record-documents').value = record ? (record.documents || '') : '';
    field('record-law').value = record ? (record.law || '') : '';
    deadlineList.replaceChildren();
    (record ? record.deadlines : [{}]).forEach(deadline => deadlineList.append(deadlineElement(deadline)));
    recordForm.hidden = false; renderDetails(); recordMessage.textContent = ''; updatePreview(); field('record-name').focus();
    return true;
  }
  field('new-record').addEventListener('click', () => openRecord(null, null));
  docxInput.addEventListener('change', async event => {
    const file = event.target.files && event.target.files[0];
    const request = ++documentRequest;
    proposals = []; docxProposals.replaceChildren(); docxApply.hidden = true;
    if (!file) { docxMessage.textContent = ''; return; }
    try {
      if (!/\.docx$/i.test(file.name) || file.size > 20 * 1024 * 1024) throw new Error('Выберите файл .docx размером не более 20 МБ');
      docxMessage.textContent = 'Читаем документ…';
      const xml = await readDocx(await file.arrayBuffer());
      const suggestions = findDocxSuggestions(docxParagraphs(xml, root.DOMParser));
      if (request !== documentRequest) return;
      if (!suggestions.length) { docxMessage.textContent = 'Подходящие формулировки не найдены. Заполните запись вручную, сверяясь с документом.'; return; }
      const labels = {name: 'Наименование субсидии', reportForm: 'Форма отчёта', documents: 'Документы', law: 'Реквизиты НПА', deadline: 'Срок представления'};
      suggestions.forEach(item => {
        const group = doc.createElement('fieldset');
        const legend = doc.createElement('legend'); legend.textContent = labels[item.kind]; group.append(legend);
        const selectLabel = doc.createElement('label'); const selected = doc.createElement('input'); selected.type = 'checkbox'; selected.checked = true;
        const selectText = doc.createElement('span'); selectText.textContent = 'Перенести это предложение'; selectLabel.append(selected, selectText); group.append(selectLabel);
        const valueLabel = doc.createElement('label'); valueLabel.textContent = item.kind === 'deadline' ? 'Название срока' : 'Предлагаемое значение';
        const value = doc.createElement(item.kind === 'documents' || item.kind === 'law' ? 'textarea' : 'input'); value.value = item.value; valueLabel.append(value); group.append(valueLabel);
        let date = null;
        if (item.kind === 'deadline') { const dateLabel = doc.createElement('label'); dateLabel.textContent = 'Дата срока'; date = doc.createElement('input'); date.type = 'date'; date.value = item.date; dateLabel.append(date); group.append(dateLabel); }
        const sourceLabel = doc.createElement('p'); sourceLabel.textContent = 'Фрагмент документа:'; group.append(sourceLabel);
        const quote = doc.createElement('blockquote'); quote.textContent = item.source; group.append(quote);
        docxProposals.append(group); proposals.push({item, selected, value, date});
      });
      docxApply.hidden = false;
      docxMessage.textContent = 'Проверьте каждое предложение по приведённому фрагменту. Не найденные и неоднозначные сведения заполните вручную.';
    } catch (error) {
      if (request === documentRequest) docxMessage.textContent = error.message || 'Не удалось прочитать документ';
    } finally { if (request === documentRequest) event.target.value = ''; }
  });
  docxApply.addEventListener('click', () => {
    const record = {name: '', reportForm: '', documents: '', law: '', deadlines: []};
    proposals.filter(proposal => proposal.selected.checked).forEach(({item, value, date}) => {
      const text = value.value.trim();
      if (item.kind === 'deadline') record.deadlines.push({name: text, rules: [{type: 'fixed', date: date.value}]});
      else if (item.kind === 'documents' || item.kind === 'law') record[item.kind] += (record[item.kind] ? '\n' : '') + text;
      else record[item.kind] = text;
    });
    if (!record.deadlines.length) record.deadlines.push({});
    if (openRecord(record, null)) docxMessage.textContent = 'Проверьте и дополните новую запись, затем сохраните её самостоятельно.';
  });
  field('rollover').addEventListener('click', () => {
    const previous = sourceYear();
    if (!previous || !root.confirm(`Создать записи ${year} года из записей ${previous} года? Прежние данные сохранятся, отметки в новых записях сбросятся.`)) return;
    try {
      const next = rollover(state, previous, year);
      if (writeState(next)) { recordMessage.textContent = 'Список нового года создан. Проверьте записи с пометкой «Требует настройки».'; }
    } catch (error) { recordMessage.textContent = error.message; }
  });
  field('backup-save').addEventListener('click', () => {
    try {
      const contents = JSON.stringify({version: 1, data: state}, null, 2);
      const url = root.URL.createObjectURL(new root.Blob([contents], {type: 'application/json'}));
      const link = doc.createElement('a'); link.href = url; link.download = `планировщик-${todayLocal()}.json`;
      doc.body.append(link); link.click(); link.remove();
      root.setTimeout(() => root.URL.revokeObjectURL(url), 1000);
      backupMessage.textContent = 'Резервная копия подготовлена для сохранения.';
    } catch (_) { backupMessage.textContent = 'Не удалось создать резервную копию.'; }
  });
  field('backup-file').addEventListener('change', async event => {
    const input = event.target;
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const next = validateBackup(JSON.parse(await file.text()));
      if (!root.confirm('Восстановление заменит все текущие данные, включая записи и календарь.' + (!recordForm.hidden ? '\nНесохранённые изменения открытой формы будут потеряны.' : '') + ' Продолжить?')) { backupMessage.textContent = 'Восстановление отменено.'; return; }
      if (writeState(next)) {
        recordForm.hidden = true; detailsIndex = null; editing = null; form.reset();
        render(); renderRecords(); backupMessage.textContent = 'Данные восстановлены.';
      } else backupMessage.textContent = 'Не удалось записать данные. Прежние данные сохранены.';
    } catch (_) { backupMessage.textContent = 'Не удалось прочитать файл: резервная копия повреждена или имеет неверный формат. Текущие данные сохранены.'; }
    finally { input.value = ''; }
  });
  field('add-deadline').addEventListener('click', () => { deadlineList.append(deadlineElement()); updatePreview(); });
  field('cancel-record').addEventListener('click', () => { recordForm.hidden = true; renderDetails(); recordMessage.textContent = 'Изменения отменены.'; });
  search.addEventListener('input', renderRecords);
  recordForm.addEventListener('input', updatePreview);
  recordForm.addEventListener('change', event => { const box = event.target.closest('.rule'); if (box) syncRule(box); updatePreview(); });
  recordForm.addEventListener('submit', event => {
    event.preventDefault();
    try {
      const record = prepareRecord(readRecord(), state.exceptions, year);
      const records = [...state.records];
      if (recordIndex === null) records.push(record); else records[recordIndex] = record;
      if (writeState({...state, records})) { recordForm.hidden = true; renderDetails(); recordMessage.textContent = 'Запись сохранена.'; }
    } catch (error) { recordMessage.textContent = error.message; }
  });
  renderRecords();
})(typeof window === 'undefined' ? globalThis : window);
