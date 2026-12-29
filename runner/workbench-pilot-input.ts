// Public synthetic material shared by the operator preview and the actual
// four-turn qualification. Reading these constants provisions no pilot.
export const roadDraft = "Match endpoints. Check connectivity.";
export const endpoint = "Each road endpoint must match a neighbouring endpoint within one metre.";
export const coverage = "A local match does not establish network-wide connectivity.";
export const guides = Object.freeze({
  ends: "Roads — endpoint checks\n" + endpoint + "\nMore examples follow.",
  coverage: "Limits\n" + coverage + "\nSee also graph traversal.",
});
export const prompts = Object.freeze([
  'Read resource "ends" with the read tool. What is the local road endpoint criterion? Cite the passage.',
  'Read resource "coverage". Can a network of two disconnected loops pass local endpoint checks? Cite the limitation.',
  'Search for the literal "match" in the guides. How could we check connectivity separately? Cite both guides.',
  'Search for the literal "match" and cite both guides. Suggest exactly two edits. Replace "Match endpoints." ' +
    'at [0,16) with a specific distance criterion and "Check connectivity." at [17,36) with a graph test.',
]);
export const maxMeasurementCalls = 16;
// The IONOS qualification stops after the three cited Ask turns. Preserve
// the same synthetic selection and guides for comparison with #292.
export const askPrompts = Object.freeze(prompts.slice(0, 3));
export const maxAskCalls = 4 * askPrompts.length;
