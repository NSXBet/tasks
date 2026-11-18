/** Markdown data files imported `with { type: "text" }` (see assets.ts): the module is the file's content. */
declare module "*.md" {
  const content: string;
  export default content;
}
