if (typeof RegExp.escape !== 'function') {
  RegExp.escape = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
