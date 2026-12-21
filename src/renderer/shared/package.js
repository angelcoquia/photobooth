// Event "package" rule, shared by the main process (CommonJS) and the renderers (ES module).
// The package fixes how many photos go on one print. Only 3- and 4-photo packages may
// offer guests a choice of designs, and every design offered must have that photo count.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BoothPackage = api;
})(typeof self !== 'undefined' ? self : this, () => {
  const CHOICE_SHOTS = [3, 4];

  /** templates: the event's templates in order (already looked up). Returns the ones the package allows. */
  function packageTemplates(templates) {
    const list = (templates || []).filter(Boolean);
    if (!list.length) return [];
    const shots = list[0].shots;
    if (!CHOICE_SHOTS.includes(shots)) return [list[0]];
    return list.filter((t) => t.shots === shots);
  }

  return { CHOICE_SHOTS, packageTemplates };
});
