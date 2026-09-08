import { marked, Renderer } from "marked";
import { type Highlighter, createHighlighter } from "shiki";
import sanitizeHtml from "sanitize-html";

let highlighter: Highlighter | null = null;

async function getHighlighter(): Promise<Highlighter> {
  if (!highlighter) {
    highlighter = await createHighlighter({
      themes: ["github-dark"],
      langs: ["typescript", "javascript", "json", "bash", "html", "css", "tsx", "jsx", "sql", "yaml", "markdown", "text", "plaintext"],
    });
  }
  return highlighter;
}

export async function renderMarkdown(markdown: string): Promise<string> {
  const hl = await getHighlighter();

  const renderer = new Renderer();
  renderer.code = ({ text, lang }) => {
    const language = lang || "text";
    try {
      return hl.codeToHtml(text, {
        lang: language,
        theme: "github-dark",
      });
    } catch {
      // Fall back to plain <pre><code> if the language isn't loaded
      const escaped = text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      return `<pre><code>${escaped}</code></pre>`;
    }
  };

  return marked.parse(markdown, { renderer }) as string;
}

/**
 * Same rendering as renderMarkdown, but sanitized afterward — for
 * user-generated content (e.g. comments) where any enrolled user, not just
 * the course instructor, can be the author. Strips scripts/handlers/etc.
 * Pure-JS (no DOM shim), so it can't leak Node-only globals into the client
 * bundle the way a jsdom-backed sanitizer can.
 */
export async function renderUserMarkdown(markdown: string): Promise<string> {
  const html = await renderMarkdown(markdown);

  return sanitizeHtml(html, {
    allowedTags: [
      "p", "br", "hr", "strong", "em", "del", "code", "pre", "span", "a",
      "ul", "ol", "li", "blockquote",
      "h1", "h2", "h3", "h4", "h5", "h6",
      "table", "thead", "tbody", "tr", "th", "td",
    ],
    allowedAttributes: {
      a: ["href", "title"],
      span: ["style", "class"],
      pre: ["style", "class", "tabindex"],
      code: ["class"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", {
        target: "_blank",
        rel: "noopener noreferrer",
      }),
    },
  });
}
