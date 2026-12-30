/** The build puts the bytes of the picture into the script, because pages can forbid loading one. */
declare module "*.png" {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}
