'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {KEY, prepareRecord} = require('./script');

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
    focus() {}
  }
  const ids = ['exception-form', 'exception-date', 'exception-type', 'exceptions', 'message', 'cancel-edit', 'record-form', 'year', 'records', 'deadline-list', 'record-message', 'preview', 'form-title', 'record-name', 'record-form-name', 'record-documents', 'record-law', 'new-record', 'add-deadline', 'cancel-record', 'details', 'search', 'upcoming', 'rollover-panel', 'rollover-description', 'rollover', 'backup-save', 'backup-file', 'backup-message'];
  const e = Object.fromEntries(ids.map(id => [id, new Element()]));
  e['record-form'].hidden = true;
  e['exception-form'].map.button = new Element();
  const window = {document: {getElementById: id => e[id], createElement: () => new Element(), body: new Element()}, localStorage: {getItem: key => data[key] || null, setItem: (key, value) => {data[key] = value;}}, confirm: () => window.answer, Blob, URL: {createObjectURL: blob => {window.download = blob; return 'blob:test';}, revokeObjectURL() {}}, setTimeout: fn => fn()};
  vm.runInNewContext(fs.readFileSync('script.js', 'utf8'), {window});
  return {e, data, window};
}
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
