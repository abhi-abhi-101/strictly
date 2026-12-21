import type { StrictFlag } from "../types.js";

export type Recipe = { codes: readonly string[]; text: string };

export const NO_IMPLICIT_ANY_RECIPES: readonly Recipe[] = [
  {
    codes: ["TS7005", "TS7034"],
    text: "A variable whose type ends up as any or any[] (TS7005, TS7034): annotate the declaration with the real type of what is stored in it, for example \"const names: string[] = [];\" or \"let parent: ts.Type | undefined = undefined;\". Look at what the code pushes into it or assigns to it further down."
  },
  {
    codes: ["TS7006", "TS7031"],
    text: "A parameter with no type (TS7006, TS7031): annotate it with the type its callers pass. Search the project for the callers."
  },
  {
    codes: ["TS7010", "TS7023", "TS7024"],
    text: "A function with no usable return type (TS7010, TS7023, TS7024): add the return type the function really returns."
  },
  {
    codes: ["TS7053"],
    text:
      "An object read with a key its type does not declare (TS7053, \"expression of type K can't be used to index type T\"): cast the object, not the key, to its current type joined with a type that declares the key, and give the value the type the code needs.\n" +
      "  - For a fixed key, declare a type once below the imports, for example \"type WithFactory = { [FACTORY_KEY]?: () => Record<string, unknown> };\", and read through it: (target as Type<unknown> & WithFactory)[FACTORY_KEY]. A type declaration is erased by the compiler, so it does not change the JavaScript.\n" +
      "  - For a key of type string, use (target as Type<unknown> & Record<string, ValueType>)[key]. A cast to Record<string, ValueType> alone is refused by the compiler for a class or function type, so keep the \"Type<unknown> &\" part (use the object's own type from the error message).\n" +
      "  - Use unknown for a value that is only passed along; use a real shape when the code reads properties of it."
  },
  {
    codes: ["TS7015"],
    text: "An object or enum read with a string key (TS7015): type the key as one of the object's keys, for example obj[key as keyof typeof obj]."
  }
];

export const STRICT_NULL_RECIPES: readonly Recipe[] = [
  {
    codes: ["TS18048", "TS18047", "TS2532", "TS2531", "TS2345", "TS2322"],
    text: "A value that may be undefined or null is used as if it were always there (TS18048, TS18047, TS2532, TS2531, TS2345, TS2322): first look for a fix in the types alone. If the receiving parameter or property already copes with undefined, widen its type (for example name?: string or string | undefined). If a variable is declared wider than what is ever stored in it, narrow its declared type."
  },
  {
    codes: ["TS18048", "TS18047", "TS2532", "TS2531", "TS2345", "TS2322"],
    text: "Only when no type-only fix exists: use the smallest runtime check that keeps the current behaviour for every input the old code handled without throwing, or a non-null assertion (!) where the value is certain to be there. Both are allowed, but they send the change to a person for review, so prefer types."
  },
  {
    codes: ["TS2366"],
    text: "A function whose ending can return undefined (TS2366): add undefined to the return type if callers cope with it."
  }
];

export function recipesFor(flag: StrictFlag, codes: readonly string[]): string[] {
  const list = flag === "noImplicitAny" ? NO_IMPLICIT_ANY_RECIPES : STRICT_NULL_RECIPES;
  const result: string[] = [];
  for (const recipe of list) {
    if (recipe.codes.some(c => codes.includes(c))) {
      result.push(recipe.text);
    }
  }
  return result;
}
