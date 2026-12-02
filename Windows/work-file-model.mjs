export function validFilename(name) {
  return typeof name === 'string' && new TextEncoder().encode(name).length <= 100 &&
    !/^[.]|[<>:"/\\|?*\u0000-\u001f\u007f]|[ .]$/u.test(name) &&
    !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name) && /\.(txt|md|csv|json)$/i.test(name);
}
export function validWorkFile(file) {
  return validFilename(file?.name) && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(file.directoryID) &&
    typeof file.preview === 'string' && file.preview.length <= 1200 && Number.isSafeInteger(file.bytes) && file.bytes >= 0;
}
