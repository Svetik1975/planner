'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {KEY, prepareRecord, readDocx, docxParagraphs, findDocxSuggestions} = require('./script');
const zlib = require('node:zlib');

function page(data = {}) {
  class Element {
    constructor() { this.children = []; this.handlers = {}; this.map = {}; this.value = ''; this.checked = false; this.hidden = false; this.textContent = ''; }
    set innerHTML(html) {
      if (html.includes('class="rule-type"')) {
        for (const c of ['rule-type', 'rule-date', 'rule-days', 'rule-day-type', 'fixed-fields', 'relative-fields']) this.map['.' + c] = new Element();
        this.map['.rule-type'].value = 'fixed'; this.map['.rule-day-type'].value = 'calendar';
        if (html.includes('class="rule-source"')) { for (const c of ['rule-source', 'rule-from', 'source-date-fields']) this.map['.' + c] = new Element(); this.map['.rule-source'].value = 'year'; }
      } else if (html.includes('class="deadline-name"')) {
        for (const c of ['deadline-name', 'deadline-documents', 'has-chain', 'rules', 'remove-deadline']) this.map['.' + c] = new Element();
      }
    }
    querySelector(s) { return this.map[s] || null; }
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
    replaceChildren() { this.children = []; }
    addEventListener(name, handler) { (this.handlers[name] ||= []).push(handler); }
    fire(name) { let result; for (const handler of this.handlers[name] || []) result = handler({target: this, preventDefault() {}}); return result; }
    click() { this.fire('click'); }
    remove() { this.parent.children = this.parent.children.filter(x => x !== this); }
    reset() {}
    focus() { window.document.activeElement = this; }
  }
  const ids = ['exception-form', 'exception-date', 'exception-type', 'exceptions', 'message', 'cancel-edit', 'record-form', 'year', 'records', 'deadline-list', 'record-message', 'preview', 'form-title', 'record-name', 'record-form-name', 'record-documents', 'record-law', 'new-record', 'add-deadline', 'cancel-record', 'details', 'search', 'upcoming', 'rollover-panel', 'rollover-description', 'rollover', 'backup-save', 'backup-file', 'backup-message', 'docx-file', 'docx-message', 'docx-proposals', 'docx-apply'];
  const e = Object.fromEntries(ids.map(id => [id, new Element()]));
  e['record-form'].hidden = true;
  e['exception-form'].map.button = new Element();
  const window = {document: {getElementById: id => e[id], createElement: () => new Element(), body: new Element()}, localStorage: {getItem: key => data[key] || null, setItem: (key, value) => {data[key] = value;}}, confirm: () => window.answer, Blob, URL: {createObjectURL: blob => {window.download = blob; return 'blob:test';}, revokeObjectURL() {}}, setTimeout: fn => fn()};
  window.DOMParser = FakeParser;
  vm.runInNewContext(fs.readFileSync('script.js', 'utf8'), {window, Blob, DecompressionStream, TextDecoder});
  return {e, data, window};
}
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function node(localName, textContent = '', childNodes = []) { return {nodeType: 1, namespaceURI: ns, localName, textContent, childNodes}; }
class FakeParser {
  parseFromString(xml) {
    const paragraphs = [...xml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)].map(match => node('p', '', [...match[1].matchAll(/<w:t>([\s\S]*?)<\/w:t>|<w:tab\/>/g)].map(part => part[0] === '<w:tab/>' ? node('tab') : node('t', part[1]))));
    return {documentElement: {localName: 'document'}, querySelector: () => null, getElementsByTagNameNS: () => paragraphs};
  }
}
function docxFixture(xml, method = 8) {
  const input = Buffer.from(xml); const name = Buffer.from('word/document.xml');
  const compressed = method === 8 ? zlib.deflateRawSync(input) : input;
  let crc = 0xffffffff;
  for (const byte of input) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  crc = (crc ^ 0xffffffff) >>> 0;
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(input.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(method, 10); central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(input.length, 24); central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(local.length + name.length + compressed.length, 16);
  return Buffer.concat([local, name, compressed, central, name, end]);
}
const sampleXml = `<w:document xmlns:w="${ns}"><w:body><w:p><w:t>Наименование субсидии: Тестовая</w:t><w:tab/><w:t>поддержка</w:t></w:p><w:p><w:t>Форма отчёта: Форма А</w:t></w:p><w:p><w:t>Получатель представляет отчёт не позднее 15.03.2027.</w:t></w:p><w:p><w:t>Перечень документов: заявление и справка.</w:t></w:p></w:body></w:document>`;
test('DOCX: распаковка, извлечение фрагментов и защита от повреждений', async () => {
  for (const method of [0, 8]) {
    const file = docxFixture(sampleXml, method);
    const xml = await readDocx(file);
    const paragraphs = docxParagraphs(xml, FakeParser);
    assert.equal(paragraphs[0], 'Наименование субсидии: Тестовая поддержка');
    const suggestions = findDocxSuggestions(paragraphs);
    assert.deepEqual(suggestions.map(x => x.kind), ['name', 'reportForm', 'deadline', 'documents']);
    assert.equal(suggestions[2].date, '2027-03-15');
    assert.equal(suggestions[2].source, paragraphs[2]);
  }
  assert.equal(findDocxSuggestions(['Получатель представляет отчёт в течение 5 рабочих дней.']).length, 0);
  assert.equal(findDocxSuggestions(['Получатель представляет отчёт до 30.02.2027.']).length, 0);
  const damaged = docxFixture(sampleXml, 0); damaged[47] ^= 1;
  await assert.rejects(readDocx(damaged));
  await assert.rejects(readDocx(Buffer.from('не документ')));
  assert.throws(() => docxParagraphs('<!DOCTYPE x><w:document/>', FakeParser));
  assert.throws(() => docxParagraphs('<w:document/>', FakeParser));
});
test('DOCX: выбор, просмотр предложений, перенос и сохранение только по команде', async () => {
  const {e, data, window} = page();
  const contents = docxFixture(sampleXml);
  const input = e['docx-file']; input.files = [{name: 'пример.docx', size: contents.length, arrayBuffer: async () => contents}];
  await input.fire('change');
  assert.equal(e['docx-proposals'].children.length, 4);
  assert.equal(e['docx-apply'].hidden, false);
  assert.equal(data[KEY], undefined);
  e['docx-proposals'].children[1].children[1].children[0].checked = false;
  e['docx-apply'].fire('click');
  assert.equal(data[KEY], undefined);
  assert.equal(e['record-name'].value, 'Тестовая поддержка');
  assert.equal(e['record-form-name'].value, '');
  assert.equal(e['deadline-list'].children[0].querySelector('.rules').children[0].querySelector('.rule-date').value, '2027-03-15');
  e['record-name'].value = 'Несохранённая запись'; window.answer = false;
  e['docx-apply'].fire('click');
  assert.equal(e['record-name'].value, 'Несохранённая запись');
  window.answer = true; e['docx-apply'].fire('click');
  input.files = [{name: 'неверный.doc', size: 100, arrayBuffer: async () => contents}]; await input.fire('change');
  assert.equal(e['docx-apply'].hidden, true);
  assert.equal(e['record-name'].value, 'Тестовая поддержка');
  assert.equal(data[KEY], undefined);
  e['record-form'].fire('submit');
  assert.equal(JSON.parse(data[KEY]).records[0].name, 'Тестовая поддержка');
});
function entry(page, label, date) {
  const {e} = page;
  e['record-name'].value = label;
  const deadline = e['deadline-list'].children[0];
  deadline.querySelector('.deadline-name').value = 'Отчёт';
  deadline.querySelector('.rules').children[0].querySelector('.rule-date').value = date;
}
test('Запись: добавление, отмена, изменение, копирование и подтверждённое удаление', () => {
  const app = page(); const {e, data, window} = app;
  e['new-record'].fire('click'); e['record-form'].fire('submit');
  assert.equal(data[KEY], undefined);
  entry(app, 'Тестовая субсидия', '2026-01-02');
  e['add-deadline'].fire('click');
  const second = e['deadline-list'].children[1];
  second.querySelector('.deadline-name').value = 'Документы';
  second.querySelector('.rules').children[0].querySelector('.rule-date').value = '2026-02-02';
  e['record-form'].fire('input');
  assert.equal(data[KEY], undefined);
  e['record-form'].fire('submit');
  assert.equal(JSON.parse(data[KEY]).records[0].deadlines.length, 2);
  let row = e.records.children[0]; row.children[4].children[1].fire('click');
  e['record-name'].value = 'Отменённое изменение'; e['cancel-record'].fire('click');
  assert.equal(JSON.parse(data[KEY]).records[0].name, 'Тестовая субсидия');
  row.children[4].children[1].fire('click'); e['record-name'].value = 'Изменено'; e['record-form'].fire('submit');
  assert.equal(JSON.parse(data[KEY]).records[0].name, 'Изменено');
  row = e.records.children[0]; row.children[4].children[2].fire('click'); e['record-form'].fire('submit');
  assert.equal(JSON.parse(data[KEY]).records.length, 2);
  assert.equal(page(data).e.records.children.length, 2);
  window.answer = false; e.records.children[0].children[4].children[3].fire('click');
  assert.equal(JSON.parse(data[KEY]).records.length, 2);
  window.answer = true; e.records.children[0].children[4].children[3].fire('click');
  assert.equal(JSON.parse(data[KEY]).records.length, 1);
});
test('Перенос года по подтверждению сохраняет старые данные и создаёт черновик', () => {
  const year = new Date().getFullYear(); const previous = year - 1;
  const old = {name: 'Субсидия', year: previous, deadlines: [{name: 'Отчёт', rules: [{type: 'relative', from: `${previous}-01-02`, source: 'date', days: 1, dayType: 'calendar'}], dates: [`${previous}-01-03`], completed: [true]}]};
  const data = {[KEY]: JSON.stringify({exceptions: {}, records: [old]})};
  const {e, window} = page(data); const before = data[KEY];
  assert.equal(e['rollover-panel'].hidden, false);
  e['backup-save'].fire('click'); assert.equal(window.download.size > 0, true);
  window.answer = false; e.rollover.fire('click'); assert.equal(data[KEY], before);
  window.answer = true; e.rollover.fire('click');
  const result = JSON.parse(data[KEY]);
  assert.deepEqual(result.records[0], old);
  assert.equal(result.records[1].draft, true);
  assert.equal(result.records[1].deadlines[0].completed[0], false);
  assert.equal(e['rollover-panel'].hidden, true);
  assert.equal(e.records.children[0].children[3].textContent, 'Требует настройки');
  assert.equal(e.upcoming.children.length, 1);
  e.records.children[0].children[4].children[1].fire('click');
  const rule = e['deadline-list'].children[0].querySelector('.rules').children[0];
  rule.querySelector('.rule-from').value = `${year}-01-02`;
  e['record-form'].fire('submit');
  assert.equal(JSON.parse(data[KEY]).records[1].draft, false);
});
test('Резервная копия: выгрузка, отказ, повреждение, восстановление и ошибка записи', async () => {
  const year = new Date().getFullYear();
  const data = {[KEY]: JSON.stringify({exceptions: {}, records: []})};
  const app = page(data); const {e, window} = app;
  e['backup-save'].fire('click');
  const exported = await window.download.text();
  assert.deepEqual(JSON.parse(exported), {version: 1, data: JSON.parse(data[KEY])});
  const exceptions = {'2026-01-01': false};
  const record = prepareRecord({name: 'Тестовая запись', reportForm: 'Форма', documents: 'Документы', law: 'НПА', deadlines: [{name: 'Отчёт', documents: 'Справка', rules: [{type: 'fixed', date: `${year}-03-02`}], completed: [true]}]}, exceptions, year);
  const backup = JSON.stringify({version: 1, data: {workingYear: year, exceptions, records: [record]}});
  const load = async contents => { e['backup-file'].files = [{text: async () => contents}]; await e['backup-file'].fire('change'); };
  const before = data[KEY];
  window.answer = false; await load(backup); assert.equal(data[KEY], before);
  window.answer = true; await load('{повреждено'); assert.equal(data[KEY], before);
  await load(JSON.stringify({version: 1, data: {exceptions: {}, records: [{name: '', year, deadlines: []}]}})); assert.equal(data[KEY], before);
  window.localStorage.setItem = () => { throw new Error('нет места'); };
  await load(backup); assert.equal(data[KEY], before);
  window.localStorage.setItem = (key, value) => {data[key] = value;};
  await load(backup);
  assert.deepEqual(JSON.parse(data[KEY]).exceptions, {'2026-01-01': false});
  const restored = page(data);
  assert.equal(restored.e.exceptions.children.length, 1);
  assert.equal(restored.e.records.children[0].children[0].textContent, 'Тестовая запись');
  assert.equal(JSON.parse(data[KEY]).records[0].deadlines[0].completed[0], true);
});
test('Цепочка этапов, обязательные правила и удаление срока с подтверждением', () => {
  const app = page(); const {e, data, window} = app;
  e['new-record'].fire('click'); entry(app, 'Субсидия', '2026-01-03');
  const deadline = e['deadline-list'].children[0];
  const chain = deadline.querySelector('.has-chain');
  chain.checked = true; chain.fire('change');
  e['record-form'].fire('submit');
  assert.equal(data[KEY], undefined);
  const rules = deadline.querySelector('.rules').children;
  for (const rule of rules.slice(1)) {
    rule.querySelector('.rule-type').value = 'relative';
    rule.querySelector('.rule-days').value = '1';
  }
  e['record-form'].fire('submit');
  assert.deepEqual(JSON.parse(data[KEY]).records[0].deadlines[0].dates, ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08']);
  e.records.children[0].children[4].children[1].fire('click');
  const edited = e['deadline-list'].children[0];
  window.answer = false; edited.querySelector('.remove-deadline').fire('click');
  assert.equal(e['deadline-list'].children.length, 1);
  window.answer = true; edited.querySelector('.remove-deadline').fire('click');
  assert.equal(e['deadline-list'].children.length, 0);
  e['record-form'].fire('submit');
  assert.equal(JSON.parse(data[KEY]).records[0].deadlines.length, 1);
});
test('Подробности, все отметки, поиск и сохранение после перезагрузки', () => {
  const now = new Date();
  const year = now.getFullYear();
  const iso = `${year}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const data = {[KEY]: JSON.stringify({exceptions: {}, records: [{name: 'Пример', year, reportForm: 'Форма', documents: 'Общий документ', law: 'НПА', deadlines: [{name: 'Отчёт', documents: 'Справка', dates: [iso, iso, iso, iso], rules: Array.from({length: 4}, () => ({type: 'fixed', date: iso})), completed: [false, false, false, false]}]}]})};
  const app = page(data); const {e} = app;
  assert.equal(e.upcoming.children.length, 4);
  e.search.value = 'СПРАВКА'; e.search.fire('input'); assert.equal(e.records.children.length, 1);
  e.search.value = 'отсутствует'; e.search.fire('input'); assert.equal(e.records.children.length, 0);
  e.search.value = ''; e.search.fire('input'); assert.equal(e.records.children.length, 1);
  e.records.children[0].children[4].children[0].fire('click');
  assert.equal(e.details.children[4].children.length, 6);
  for (let i = 0; i < 4; i++) {
    const checkbox = e.details.children[4].children[i + 2].children[0];
    checkbox.checked = true; checkbox.fire('change');
    assert.equal(JSON.parse(data[KEY]).records[0].deadlines[0].completed[i], true);
    assert.equal(e.upcoming.children.length, i === 3 ? 1 : 3 - i);
  }
  assert.equal(e.records.children[0].children[3].textContent, 'Все выполнены');
  let checkbox = e.details.children[4].children[2].children[0]; checkbox.checked = false; checkbox.fire('change');
  assert.equal(JSON.parse(data[KEY]).records[0].deadlines[0].completed[0], false);
  const reloaded = page(data);
  assert.equal(reloaded.e.upcoming.children.length, 1);
  reloaded.e.records.children[0].children[4].children[0].fire('click');
  assert.equal(reloaded.e.details.children[4].children[2].children[0].checked, false);
  assert.equal(reloaded.e.details.children[4].children[3].children[0].checked, true);
  for (let i = 1; i < 4; i++) {
    const current = reloaded.e.details.children[4].children[i + 2].children[0]; current.checked = false; current.fire('change');
    assert.equal(JSON.parse(data[KEY]).records[0].deadlines[0].completed[i], false);
  }
  assert.equal(reloaded.e.upcoming.children.length, 4);
  assert.match(reloaded.e.records.children[0].children[3].textContent, /ещё 2/);
  reloaded.window.localStorage.setItem = () => { throw new Error('storage'); };
  checkbox = reloaded.e.details.children[4].children[2].children[0]; checkbox.checked = true; checkbox.fire('change');
  assert.equal(checkbox.checked, false);
  assert.equal(JSON.parse(data[KEY]).records[0].deadlines[0].completed[0], false);
});
test('Несохранённая форма не заменяется и не закрывается при отказе', async () => {
  const app = page(); const {e, data, window} = app;
  const year = new Date().getFullYear();
  e['new-record'].fire('click'); entry(app, 'Сохранённая', `${year}-06-01`); e['record-form'].fire('submit');
  const saved = data[KEY];
  e['new-record'].fire('click'); entry(app, 'Несохранённая', `${year}-06-02`);
  window.answer = false;
  e['new-record'].fire('click');
  assert.equal(e['record-name'].value, 'Несохранённая');
  e.records.children[0].children[4].children[1].fire('click');
  assert.equal(e['record-name'].value, 'Несохранённая');
  e.records.children[0].children[4].children[2].fire('click');
  assert.equal(e['record-name'].value, 'Несохранённая');
  e.records.children[0].children[4].children[3].fire('click');
  assert.equal(e['record-name'].value, 'Несохранённая');
  assert.equal(e['record-form'].hidden, false);
  assert.equal(data[KEY], saved);
  e['backup-file'].files = [{text: async () => JSON.stringify({version: 1, data: {exceptions: {}, records: []}})}];
  await e['backup-file'].fire('change');
  assert.equal(e['record-name'].value, 'Несохранённая');
  assert.equal(data[KEY], saved);
  window.answer = true;
  e.records.children[0].children[4].children[1].fire('click');
  assert.equal(e['record-name'].value, 'Сохранённая');
});
test('После изменения отметки фокус возвращается на ту же отметку', () => {
  const year = new Date().getFullYear();
  const record = prepareRecord({name: 'Проверочная', deadlines: [{name: 'Отчёт', rules: Array.from({length: 4}, () => ({type: 'fixed', date: `${year}-06-01`}))}]}, {}, year);
  const {e, window} = page({[KEY]: JSON.stringify({exceptions: {}, records: [record]})});
  e.records.children[0].children[4].children[0].fire('click');
  const old = e.details.children[4].children[3].children[0];
  old.focus(); old.checked = true; old.fire('change');
  const current = e.details.children[4].children[3].children[0];
  assert.notEqual(current, old);
  assert.equal(window.document.activeElement, current);
  current.checked = false; current.fire('change');
  assert.equal(window.document.activeElement, e.details.children[4].children[3].children[0]);
});
test('Полный сценарий: запись, календарь, отметка, копия и восстановление', async () => {
  const app = page(); const {e, data, window} = app;
  const year = new Date().getFullYear();
  e['new-record'].fire('click'); entry(app, 'Проверочная субсидия', `${year}-06-01`);
  e['record-form-name'].value = 'Проверочная форма';
  e['record-documents'].value = 'Проверочный документ';
  e['record-form'].fire('submit');
  let record = JSON.parse(data[KEY]).records[0];
  const firstDate = record.deadlines[0].dates[0];
  e['exception-date'].value = firstDate; e['exception-type'].value = 'false';
  e['exception-form'].fire('submit');
  record = JSON.parse(data[KEY]).records[0];
  assert.notEqual(record.deadlines[0].dates[0], firstDate);
  e.search.value = 'ДОКУМЕНТ'; e.search.fire('input');
  assert.equal(e.records.children.length, 1);
  e.records.children[0].children[4].children[0].fire('click');
  const check = e.details.children[4].children[2].children[0]; check.checked = true; check.fire('change');
  assert.equal(JSON.parse(data[KEY]).records[0].deadlines[0].completed[0], true);
  e['backup-save'].fire('click'); const backup = await window.download.text();
  window.answer = true; e.records.children[0].children[4].children[3].fire('click');
  assert.equal(JSON.parse(data[KEY]).records.length, 0);
  e['backup-file'].files = [{text: async () => backup}]; await e['backup-file'].fire('change');
  const restored = JSON.parse(data[KEY]);
  assert.equal(restored.records[0].name, 'Проверочная субсидия');
  assert.equal(restored.records[0].deadlines[0].dates[0], record.deadlines[0].dates[0]);
  assert.equal(restored.records[0].deadlines[0].completed[0], true);
  assert.equal(restored.exceptions[firstDate], false);
  assert.equal(page(data).e.records.children.length, 1);
});
