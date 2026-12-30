import { autocompletion, type Completion, type CompletionSource } from "@codemirror/autocomplete";
import { keywordCompletionSource, schemaCompletionSource, type SQLConfig, type SQLDialect } from "@codemirror/lang-sql";
import { LanguageSupport } from "@codemirror/language";

const TABLES = { name: "Tables", rank: 0 };
const WORDS = { name: "SQL", rank: 1 };

/** The same suggestions under a heading. A list is reused as long as its source reuses it. */
function under(section: typeof TABLES, source: CompletionSource, kind: (option: Completion) => string): CompletionSource {
  const lists = new WeakMap<readonly Completion[], readonly Completion[]>();
  return (context) => {
    const result = source(context);
    if (!result || result instanceof Promise) return result;
    let options = lists.get(result.options);
    if (!options) {
      options = result.options.map((option) => ({ ...option, section, detail: undefined, type: kind(option) }));
      lists.set(result.options, options);
    }
    return { ...result, options };
  };
}

/** SQL with tables first, then words of the language. */
export function sqlWithSuggestions(dialect: SQLDialect, schema: SQLConfig["schema"]): LanguageSupport {
  const { language } = dialect;
  return new LanguageSupport(language, [
    language.data.of({
      autocomplete: under(TABLES, schemaCompletionSource({ dialect, schema }), () => "table"),
    }),
    language.data.of({
      autocomplete: under(WORDS, keywordCompletionSource(dialect, true), (o) =>
        o.type === "type" ? "data type" : o.type === "keyword" ? "keyword" : "function",
      ),
    }),
  ]);
}

const TABLE_ICON = '<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>';
const WORD_ICON = '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>';

export const suggestions = autocompletion({
  icons: false,
  tooltipClass: () => "sql-suggestions",
  addToOptions: [
    {
      position: 20,
      render: (option) => {
        const plate = document.createElement("span");
        plate.className = "sql-suggestion-plate";
        plate.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${option.type === "table" ? TABLE_ICON : WORD_ICON}</svg>`;
        return plate;
      },
    },
    {
      position: 90,
      render: (option) => {
        const kind = document.createElement("span");
        kind.className = "sql-suggestion-kind";
        kind.textContent = option.type ? option.type[0].toUpperCase() + option.type.slice(1) : "";
        return kind;
      },
    },
  ],
});
