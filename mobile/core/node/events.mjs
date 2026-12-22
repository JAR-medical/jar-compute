export default class EventEmitter {
  handlers = {};
  on(name, fn) { (this.handlers[name] ??= []).push(fn); }
  emit(name, value) { for (const fn of this.handlers[name] || []) fn(value); }
}
