import { safeWording } from "./security-payload.ts";
import { credentialFree } from "./workbench-credential-check.ts";

// Accept only bounded data records, including when the reader is called
// directly with a non-JSON value.
export function fields(row:object,required:string,optional = "") {
  const keys = required.split(" "), allowed = keys.concat(optional ? optional.split(" ") : []);
  return !!row && Object.getPrototypeOf(row) === Object.prototype && keys.every(k => Object.hasOwn(row,k)) &&
    Reflect.ownKeys(row).every(k => {
      const field = Object.getOwnPropertyDescriptor(row,k);
      return typeof k === "string" && allowed.includes(k) && field?.enumerable && "value" in field;
    });
}

export function list<T>(rows:T[],max:number,valid:(row:T)=>boolean) {
  if (!Array.isArray(rows) || Object.getPrototypeOf(rows) !== Array.prototype ||
      rows.length > max || Reflect.ownKeys(rows).length !== rows.length + 1) return false;
  for (let i = 0; i < rows.length; i++) {
    const item = Object.getOwnPropertyDescriptor(rows,i);
    if (!item?.enumerable || !("value" in item) || !valid(item.value)) return false;
  }
  return true;
}

export const clean = (s:string) => credentialFree(Buffer.from(s.normalize("NFKC")));
export function wording(s:string) {
  if (!safeWording(s)) return false;
  const plain = s.normalize("NFKC");
  return safeWording(plain) && !/\b(?:javascript|data|file|blob|https?|mailto|ftp):\S|\/\/|[\\{}=]/i.test(plain) && clean(plain);
}
