declare const __ts: unique symbol;
declare const __at: unique symbol;
declare const __ms: unique symbol;

export type Ts = number & { readonly [__ts]: true };
export type At = number & { readonly [__at]: true };
export type Ms = number & { readonly [__ms]: true };

export const ts = (n: number): Ts => n as Ts;
export const at = (n: number): At => n as At;
export const ms = (n: number): Ms => n as Ms;
