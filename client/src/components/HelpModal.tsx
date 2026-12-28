import { useEffect } from "react";
import { useAppDispatch, useAppSelector } from "../store";
import { closeHelp, setHelpLang, setHelpTab } from "../store/uiSlice";
import { useBackdropClose } from "../hooks/useBackdropClose";

export function HelpModal() {
  const dispatch = useAppDispatch();
  const backdrop = useBackdropClose(() => dispatch(closeHelp()));
  const open = useAppSelector((s) => s.ui.helpOpen);
  const tab = useAppSelector((s) => s.ui.helpTab);
  const lang = useAppSelector((s) => s.ui.helpLang);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") dispatch(closeHelp());
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [open, dispatch]);

  if (!open) return null;

  return (
    <div className="modal-backdrop show" {...backdrop}>
      <div className="modal help-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header help-header">
          <div className="help-tabs">
            <button
              className={`help-tab${tab === "user" ? " active" : ""}`}
              onClick={() => dispatch(setHelpTab("user"))}
            >
              {lang === "en" ? "User Guide" : "คู่มือผู้ใช้"}
            </button>
            <button
              className={`help-tab${tab === "mcp" ? " active" : ""}`}
              onClick={() => dispatch(setHelpTab("mcp"))}
            >
              {lang === "en" ? "MCP" : "MCP"}
            </button>
          </div>
          <div className="help-lang-switch">
            <button
              className={`help-lang${lang === "en" ? " active" : ""}`}
              onClick={() => dispatch(setHelpLang("en"))}
            >
              EN
            </button>
            <button
              className={`help-lang${lang === "th" ? " active" : ""}`}
              onClick={() => dispatch(setHelpLang("th"))}
            >
              TH
            </button>
          </div>
          <button className="help-close" onClick={() => dispatch(closeHelp())} title="Close (Esc)">
            ×
          </button>
        </div>
        <div className="help-body">
          {tab === "user"
            ? lang === "en"
              ? <UserGuideEn />
              : <UserGuideTh />
            : lang === "en"
              ? <McpGuideEn />
              : <McpGuideTh />}
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
// USER GUIDE — English
// ═══════════════════════════════════════════════════════════════
function UserGuideEn() {
  return (
    <div className="help-content">
      <h2>WikiKai — User Guide</h2>
      <p>
        A portal for browsing <strong>knowledge documents</strong>. Each knowledge document
        contains multiple <strong>pages</strong> (tabs) of markdown content with Mermaid
        diagrams, Chart.js graphs, and stat cards.
      </p>

      <h3>Layout</h3>
      <ul>
        <li>
          <strong>Left sidebar</strong> — all knowledge entries, grouped by project, sorted by most recently updated
        </li>
        <li>
          <strong>Right content area</strong> — tab strip for pages, rendered markdown body
        </li>
        <li>
          <strong>Search box (top)</strong> — filters sidebar by title/tag (single char works); use the tag button before the archive button to select exact tag filters. Full-text content search across all pages starts when you type ≥ 3 characters. Ask in whole sentences — results are ranked by how rare each word is, so the words that identify your subject decide the order and filler words cost nothing. Thai, English or a mix, and asking in one language finds pages written in the other
        </li>
      </ul>

      <h3>ID notation — &amp; vs #</h3>
      <p>
        Two different markers so the same number doesn't get confused with a different scope:
      </p>
      <table>
        <thead><tr><th>Symbol</th><th>Means</th><th>Where you see it</th></tr></thead>
        <tbody>
          <tr><td><code>&amp;N</code></td><td>knowledge id (the whole document / topic)</td><td>sidebar badge, header big badge, info popover</td></tr>
          <tr><td><code>#N</code></td><td>page id (a tab inside a document)</td><td>tab strip, row-2 meta, search results</td></tr>
        </tbody>
      </table>
      <p>
        Example: <code>&amp;3 #12</code> = page id 12, which lives inside knowledge id 3.
        URLs use the same convention with <code>&amp;</code> in the path and <code>#</code> in the fragment:
        <code>/&amp;3/#12:42</code>.
      </p>

      <h3>Navigation</h3>
      <table>
        <thead>
          <tr>
            <th>Action</th>
            <th>How</th>
          </tr>
        </thead>
        <tbody>
          <tr><td>Open a knowledge</td><td>Click an item in the sidebar</td></tr>
          <tr><td>Switch page</td><td>Click a tab above the content</td></tr>
          <tr><td>Reorder or move a page</td><td>Grab a page's drag handle (⋮⋮, appears on hover in the sidebar) → drag <strong>up/down</strong> to reorder within the topic, or drop it <strong>onto another topic</strong> to move the page there (it appends to that topic's pages). The target topic highlights while you hover it</td></tr>
          <tr><td>Add a knowledge / page</td><td>Hover a <strong>project header</strong> in the sidebar → click its <strong>id badge</strong> → <Kbd>New knowledge</Kbd> to create one in that project (the same menu copies the id, opens the project alone, or renames it). To add a <strong>page</strong>, click the <code>&amp;N</code> badge (sidebar topic row or topbar) → <Kbd>Add page</Kbd>. Both prompt for a title, then open the new entry</td></tr>
          <tr><td>Filter sidebar by project</td><td>Click the <Kbd>⏷ ทุก project</Kbd> button next to the <strong>WikiKai</strong> logo (top-left of the topbar) → check / uncheck projects. The input at the top of the dialog plus the <Kbd>+ เพิ่ม</Kbd> button registers a brand-new empty project so it shows up in the picker before you've moved any documents into it. 🗑 deletes the project + all its knowledge (typed-confirm required)</td></tr>
          <tr><td>Add or edit knowledge tags</td><td>Click the knowledge's <code>&amp;N</code> badge → <Kbd>จัดการ tags</Kbd> (immediately before <Kbd>Edit knowledge name</Kbd>). In the dialog, type a tag and press Enter, paste comma-separated tags, choose an existing suggestion, or remove a tag with <Kbd>×</Kbd>. The <Kbd>i</Kbd> info popover has the same editor. Tags appear as chips in the sidebar and its filter matches tag text. Limit: 20 tags per knowledge, 60 characters each</td></tr>
          <tr><td>Filter sidebar by tags</td><td>Click the tag button immediately before <Kbd>Show archived only</Kbd> → search and check one or more tags. A topic is shown when it matches <strong>any</strong> selected tag. The active filters appear as removable chips on the next line; click <Kbd>Clear</Kbd> to remove the whole selection</td></tr>
          <tr><td>Star important topics</td><td>Hover a sidebar topic and click its star, or the star button just before <Kbd>i</Kbd> in the header. Use the star button beside the sidebar filter input to show starred topics only. Stars are saved in this browser localStorage, not shared metadata</td></tr>
          <tr><td>Project icon</td><td>Hover a project's name in the sidebar, click its number, then <Kbd>Change icon</Kbd>. Search in English and click an icon, or <Kbd>Remove icon</Kbd> to go back to the folder. Or ask your AI assistant, e.g. "give every project an icon that fits its name". Anyone who can edit the project can change it, and everyone sees it</td></tr>
          <tr><td>Project calendar</td><td>Click the calendar icon at the right of a project's name in the sidebar. A month view replaces the document pane and lists, per day, every knowledge whose pages were created or edited that day (days follow your browser's time zone). The number after each title counts that day's pages — green when at least one was created. <Kbd>Show pages</Kbd> also lists the pages inside each cell: <strong>+</strong> created, <strong>✎</strong> edited, <code>×N</code> changes that day. <Kbd>+ Created</Kbd> and <Kbd>✎ Edited</Kbd> (both on by default) narrow every cell, the day list and the month totals to new pages or to edits only — a page created and then edited that day counts as one creation under Created and as its edits under Edited. These choices are remembered in this browser. Click a day for the full list, a title to open it, and <Kbd>‹</Kbd> <Kbd>›</Kbd> / <Kbd>Today</Kbd> to change month. Built from the activity log, so deleted pages do not appear</td></tr>
          <tr><td>Project tasks</td><td>Switch project views in the top bar beside Search, or expand a project in the sidebar to see icons under its name for its <strong>Board</strong>, <strong>Tasks</strong>, <strong>Gantt</strong>, <strong>Notes</strong> and <strong>Files</strong> tabs. An icon is blue when the tab has something on it and grey when it is empty; archived tasks and notes do not count. Drag a card to change its status or its place in the queue: the board order is the order agents pick up work. Add a task in the box under <Kbd>Todo</Kbd> on the Board or at the top of the Tasks tab, which puts it in Todo on the module chosen, or the project's first module when <Kbd>All</Kbd> is chosen. Click a day on the Calendar to add a task scheduled for that day. Click a title to open it. Tasks with a start or due date appear on the calendar; overdue tasks are red. The calendar icon is always at the right of the project's name and follows its own colours: red when an open task is overdue, orange when an open task is between its start and due dates, green when due dates are still ahead or every task is done, and blue when no open task has a due date. A task with no start date counts from its due date. Archive a task to hide it. Only an admin can delete an archived task.</td></tr>
          <tr><td>Gantt and milestones</td><td>The <strong>Gantt</strong> tab shows tasks as bars from their start to their due date. Drag a bar to move it, or drag either end to change one date. Click the empty row of a task with no dates to schedule it on that day. Choose Day, Week or Month zoom, and group rows by module or by milestone. Press <Kbd>+</Kbd> in the Milestones row to add a <strong>milestone</strong>, a named date shown as a diamond; drag it to change the date, or click it to rename it, mark it reached or delete it. Tasks join a milestone from the Milestone field when you open them, and the milestone counts how many are done.</td></tr>
          <tr><td>Notes</td><td>The <strong>Notes</strong> tab holds quick notes for a project, in the style of Google Keep. Use <Kbd>Take a note…</Kbd> at the top, or the checkbox icon for a list; clicking away saves. Click a card to edit it, and changes save themselves shortly after you stop typing. Hover a card to pick a colour, pin it to the top, archive it or move it to the trash. Drag cards to reorder them. Search and label chips narrow the grid. Trash keeps a note until someone deletes it forever. Everyone with edit access to the project shares its notes. AI agents can also search, read, add and edit notes through MCP.</td></tr>
          <tr><td>Files</td><td>The <strong>Files</strong> tab lists everything a project stores and the space it takes. Files attached to a document or task are listed by themselves, a document's in <Kbd>Documents</Kbd> under its own folder. Add others with <Kbd>Upload</Kbd> or by dropping them on the list (max 50MB each), and sort them into folders with <Kbd>New folder</Kbd>. Filter by <Kbd>Images</Kbd>, <Kbd>Video</Kbd>, <Kbd>PDF</Kbd>, <Kbd>Other</Kbd> or <Kbd>Unused</Kbd>, or search by name; both look in the current folder and the ones below it. Click a file to view it, see its details and where it is used, download it, or copy it for a document. Tick files or folders to rename, move or delete them. Moving and renaming never break a link in a document. A file that is in use cannot be deleted, and an unused one stays until someone deletes it.</td></tr>
          <tr><td>Apps</td><td>Ask the AI for a mockup, an interactive infographic or a small tool, and it builds one from HTML, JavaScript and CSS files. Apps are kept on the <strong>Files</strong> tab: use the <Kbd>Apps</Kbd> filter, and click one to run it. The panel beside it has its fixed link (<code>/app/12</code>), <Kbd>Copy for a document</Kbd>, where it is used, and every version, which you can open or <Kbd>Restore</Kbd>. In a document an app runs right on the page, on public share pages too; drag its bottom edge to change the height. An app cannot reach your login or anything stored in WikiKai, and what you type into it is gone on reload.</td></tr>
          <tr><td>Notes on a phone</td><td>Open <code>/notes</code> for a project's notes without the documents around them. The Calendar, Tasks, Board, Gantt and Files tabs stay one tap away, in the top bar. Tap the project name to change project; the last one you used opens next time. Use the browser's <strong>Add to Home Screen</strong> on this page to keep it as an app.</td></tr>
          <tr><td>Board instructions</td><td>The line above the Board and the Tasks list says how to work on that board. People and AI both read it: an agent gets the full text each time it lists or opens tasks. Click the line to edit it, as many lines as you like, and click elsewhere to save. Each module has its own, and those of <strong>General</strong> apply to every board, so General lists every module's while another module shows General's and its own. You can also ask your AI to write them, so that every later session starts from the same understanding. If someone else changed the text while you were typing, yours stays on screen until you choose which to keep.</td></tr>
          <tr><td>Task comments</td><td>Open a task and press <Kbd>Comments</Kbd> at the top, or scroll down, to add as many comments as you like, newest first. They take markdown, and <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd> posts. Each shows who wrote it and when, with an <strong>AI</strong> mark on those an agent wrote for that person, and the card shows how many there are. Agents add their progress and findings here and read the latest ones when they open the task. A comment is saved by itself, so it never clashes with someone editing the same task. You can edit or delete your own, including your agents'; an admin can delete anyone's. Search finds a task by its comments too.</td></tr>
          <tr><td>Modules and columns</td><td>A <strong>module</strong> is a separate board inside a project. Choose one in the bar under the tabs, and press <Kbd>+</Kbd> to add one. The Tasks tab and the Calendar can also show <Kbd>All</Kbd>. Each module's name takes the calendar icon's colour, worked out from that module's own tasks, and its number counts the tasks not done yet. A module's <Kbd>⋯</Kbd> menu renames, moves or deletes it; a module can only be deleted when it has no tasks, archived ones included, and General always stays because its instructions apply to every board. <Kbd>+ Add column</Kbd> adds your own column, tied to one status for good. The four built-in columns (Todo, Doing, Review, Done) show a lock and their own colour, and cannot be renamed or deleted. Deleting your own column moves its cards to the built-in column of the same status. Agents only take work from a built-in Todo column, so a column such as Backlog holds work that is not ready.</td></tr>
          <tr><td>Move knowledge to a different project</td><td>Open the info popover (<Kbd>i</Kbd>), click the <strong>project</strong> row → inline editor with autocomplete. Type a known project or any new name; Enter saves, Esc cancels. Empty value detaches the knowledge from any project</td></tr>
          <tr><td>Show info (session, tokens, prompt)</td><td>Click the <Kbd>i</Kbd> button left of the title</td></tr>
          <tr><td>Knowledge actions (copy / add page / tags / edit / share / delete)</td><td>Click the <code>&amp;N</code> badge — in the topbar <strong>or</strong> on a sidebar topic row — to open the same menu: copy id, copy content, add page, share, manage tags, rename, delete</td></tr>
          <tr><td>Share a topic publicly (no login)</td><td>Click the <code>&amp;N</code> badge → <Kbd>Share…</Kbd> to turn on a <strong>read-only public link</strong> (<code>/share/&lt;token&gt;</code>). Anyone with the link reads the document without logging in, and cannot edit. On a desktop or landscape tablet they get a page list down the left like the normal view; narrower screens get a page dropdown instead. Diagrams, charts and images stay clickable — they open the same fullscreen viewers and lightbox you get when signed in. A chain-link icon appears next to the <code>&amp;N</code> badge of every shared topic — in the sidebar and the topbar — so you can see at a glance which documents are public; click it to reopen this dialog. Copy the link, regenerate it (the old one stops working), or turn sharing off from the same dialog. Needs edit access to the topic's project</td></tr>
          <tr><td>Password-protect a share link</td><td>In the same share dialog, under <strong>Who can open the link</strong>, pick <em>user + password required</em> instead of <em>open to anyone</em>. Then add one or more <strong>share users</strong> for this topic: a username, a password, and an optional number of days until it expires — as you type the days, the dialog shows the exact date and time it will lapse (leave it blank for no expiry; there is no upper limit). Readers who open the link see a sign-in form first; a correct pair unlocks the document on that browser for up to 30 days or until the user expires, and there is a sign-out button in the header. Expired users stay in the list greyed out with an <em>expired</em> tag so you can see who to renew; delete any user to lock them out immediately. These share users belong to this one topic only — they are not portal accounts and cannot see anything else. Switch back to <em>open to anyone</em> at any time; the users stay saved for later</td></tr>
          <tr><td>Caption a picture or a block</td><td>A diagram, chart or card carries its caption in the <code>{'{'}@N "…"{'}'}</code> annotation; a picture uses its <strong>alt text</strong> — the <code>![…]</code> part. In <code>![Raw API fetch screen](src "Pick source and period, then Preview w=520")</code> the caption under the image is <em>Raw API fetch screen</em>, while the title slot stays a hover tooltip for the longer description. A picture only gets the visible caption when it stands alone in its paragraph; one inside a sentence shows none, so the prose is not cut in half</td></tr>
          <tr><td>Resize a diagram</td><td>Hover a Mermaid diagram and drag the handle on its <strong>bottom edge</strong>; the diagram scales to the height you pick and its width follows, so the drawing grows or shrinks as a whole. This also lifts the default height cap that otherwise crops a tall diagram. A chip next to the handle shows the size in pixels while you drag — pictures show one too, reporting whichever side you grabbed (or both from the corner). Double-click the handle to go back to the natural size. Unlike the reading column, this is saved into the document — everyone who opens it, including via a share link, sees the size you chose</td></tr>
          <tr><td>Resize the reading column</td><td>Drag the handle on the <strong>right edge of the article</strong> to widen or narrow it; double-click the handle to reset. The width is remembered in this browser and applies to both the normal view and public share links</td></tr>
          <tr><td>Search within content</td><td>Type ≥ 3 chars in the search box → click result → jumps to that line. Whole questions work better than keywords. Matched words are highlighted in each snippet; a hit tagged <strong>partial</strong> matched only part of what you asked (hover to see which part). The header shows how many of the total matches you are looking at. Matching tasks and notes appear above the documents, and clicking one opens it on its project. Type <code>T12</code> or <code>N12</code> to go straight to that task or note.</td></tr>
          <tr><td>Toggle light/dark</td><td>Click <Kbd>☾</Kbd> / <Kbd>☀</Kbd></td></tr>
          <tr><td>Refresh</td><td>Click <Kbd>↻</Kbd></td></tr>
          <tr><td>See what the AI is doing</td><td>A pill just right of the <strong>WikiKai logo</strong> shows the name of the <strong>MCP tool the AI called most recently</strong> (e.g. <code>edit_section</code>), live as it happens — reads included, not just edits, and calls the AI gets wrong (bad argument, unknown tool) show up too instead of passing silently. It holds the last name for <strong>30 seconds</strong> after the call and then disappears, so an empty topbar means the AI has been idle. Open a tab mid-activity and it catches up on the current name straight away</td></tr>
          <tr><td>Open help (this dialog)</td><td>Click <Kbd>?</Kbd></td></tr>
          <tr><td>Close any dialog</td><td>Press <Kbd>Esc</Kbd> or click outside</td></tr>
        </tbody>
      </table>

      <h3>Deep-link URLs (shareable)</h3>
      <p>
        Knowledge lives in the <strong>path</strong> (with the <code>&amp;</code> marker), the page lives in
        the <strong>fragment</strong> (after <code>#</code>). The URL bar shows where you are at a glance:
      </p>
      <table>
        <thead><tr><th>URL</th><th>Goes to</th></tr></thead>
        <tbody>
          <tr><td><code>/&amp;2</code></td><td>knowledge &amp;2, first tab (auto-picked)</td></tr>
          <tr><td><code>/&amp;2/#5</code></td><td>knowledge &amp;2, opens tab with page #5</td></tr>
          <tr><td><code>/&amp;2/#5:42</code></td><td>knowledge &amp;2, page #5, scrolls near line 42</td></tr>
          <tr><td><code>/?calendar=7&amp;month=2026-09</code></td><td>calendar of project id 7 for September 2026 (omit <code>month</code> for this month)</td></tr>
          <tr><td><code>/?calendar=7&amp;view=notes&amp;note=3</code></td><td>notes of project id 7, with note 3 open</td></tr>
          <tr><td><code>/?calendar=7&amp;view=files&amp;folder=4&amp;file=9</code></td><td>files of project id 7, in folder 4, with file 9 open (leave out <code>folder</code> for the top level)</td></tr>
          <tr><td><code>/app/12</code></td><td>app 12 on its own, filling the window (<code>?version=3</code> opens an older version)</td></tr>
          <tr><td><code>/notes</code></td><td>notes on their own, for a phone; opens the project you used last</td></tr>
          <tr><td><code>/?calendar=7&amp;view=board&amp;module=2</code></td><td>board of module id 2 in project id 7 (with no <code>module</code>, the Board opens the first module, and Tasks and the Calendar show all)</td></tr>
          <tr><td><code>/?calendar=7&amp;view=board&amp;task=12</code></td><td>board of project id 7, with task T12 open (<code>view</code> is <code>list</code> for the Tasks tab, <code>board</code>, <code>gantt</code>, <code>notes</code> or <code>files</code>; omit it for the calendar)</td></tr>
          <tr><td colSpan={2} style={{ paddingTop: 8, color: "var(--text-3)" }}>Legacy URLs still work:</td></tr>
          <tr><td><code>/#&amp;2/5:42</code></td><td>same as <code>/&amp;2/#5:42</code></td></tr>
          <tr><td><code>/#2/5:42</code></td><td>same as <code>/&amp;2/#5:42</code> (oldest format)</td></tr>
        </tbody>
      </table>

      <h3>Edit / Delete</h3>
      <ul>
        <li><strong>Edit raw</strong> — edits the raw markdown in place; select text in the page first to scroll, focus and select the matching source. That source stays marked with an amber highlight and a bar in the margin until you edit inside it or press <Kbd>Esc</Kbd>, so you can still find it after clicking elsewhere. Saving re-renders immediately</li>
        <li><strong>Delete page</strong> — removes the current page only; other pages in the knowledge stay</li>
      </ul>

      <h3>Content features</h3>
      <ul>
        <li><strong>Mermaid diagrams</strong> — Flowchart, ER, Sequence, Gantt, State (rendered client-side, theme-aware)</li>
        <li><strong>Chart.js</strong> — Bar, Line, Doughnut, etc. (interactive, hover for tooltips). Use a single <code>```chart</code> fence for one chart, or <code>```chart-grid</code> with a JSON array of configs to lay them side-by-side</li>
        <li><strong>Stat cards</strong> — number boxes with semantic colors (purple/blue/green/amber/red/cyan)</li>
        <li><strong>Step cards</strong> — <code>```steps</code> takes a JSON array of <code>{`{ title, body }`}</code> objects (body supports markdown). Auto-numbered circles, responsive grid</li>
        <li><strong>HTML embed</strong> — <code>```html-embed</code> for <em>flexible content</em>: richer tables (row colors, col-span, sticky headers), custom card/grid layouts, inline SVG, <code>&lt;details&gt;</code>, iframes. Inline <code>style</code> + scoped <code>&lt;style&gt;</code> + classes all work. <code>&lt;script&gt;</code> is inert by design</li>
        <li><strong>App — <code>```app</code> fence</strong> — runs one of the project's apps in the page: <code>{`{"src": "/app/12", "height": 480}`}</code>. For what the blocks above cannot do: a mockup to click through, a calculator, a chart to explore. ECharts, D3, Mermaid, React, React Flow, Tailwind are built in; other libraries can be loaded from a CDN</li>
        <li><strong>Inline image (recommended)</strong> — once uploaded via <code>add_image</code>, embed the <code>/img/&lt;hash&gt;.&lt;ext&gt;</code> path with plain markdown <code>![alt](/img/…)</code>. Works in paragraphs, list items, AND markdown table cells. Sizing via the title slot — <code>![alt](src "WxH")</code>, <code>"Wx"</code>, <code>"xH"</code>, or <code>"caption w=300 h=200"</code>. <strong>Drag the right/bottom/corner of any rendered image</strong> to resize live — the new size is persisted back to the title slot. <strong>Click the image</strong> to open a fullscreen lightbox. Aspect ratio is always preserved (max-width / max-height + auto on the other axis)</li>
        <li><strong>Image gallery — <code>```images</code> fence</strong> (specialised) — JSON array of <code>{`{ src, alt?, caption? }`}</code>; renders a uniform thumbnail grid with click-to-lightbox. Useful for 4+ side-by-side screenshots. For 1–3 images, plain markdown above is simpler and now equivalent</li>
        <li><strong>Uploading an image (for AI)</strong> — the AI calls <code>get_upload_url</code> and sends the file with <code>curl --data-binary @shot.png '&lt;image_url&gt;'</code>, so the bytes go from disk to the server without passing through the model. Base64 uploads are not accepted — writing a picture out as text costs a huge number of tokens. A file already on the server machine can use <code>add_image({`{ path }`})</code> instead (off until the server sets <code>WIKIKAI_IMAGE_IMPORT_ROOTS</code>). The result carries a ready <code>markdown</code> line with a path such as <code>/img/&lt;hash&gt;.png</code> — never the domain, so documents survive a move — plus <code>warnings</code> when the picture will look soft: capture screenshots as PNG at 2x for crisp figures. When the AI looks at an image with <code>get_image</code> it gets a copy no larger than 1280px on the long side, which keeps screenshot text readable at a fraction of the tokens; the stored original is never changed and <code>original: true</code> fetches it</li>
        <li><strong>File attachment — <code>```file</code> fence</strong> — any downloadable file (PDF, CSV, XLSX, ZIP, …). The AI uploads it with <code>add_file</code> and pastes the returned fence: JSON <code>{`{ src, name, size_bytes, mime, description? }`}</code> (or an array for several files). Renders a card with the filename, size, type, description, a <strong>View</strong> button and a <strong>Download</strong> button. View opens a large in-app dialog: images, PDFs, audio and video render natively, and <em>any</em> text file (CSV, JSON, .http, .sql, .yaml, even without an extension — the server sniffs the bytes) shows as plain text right there; the dialog also offers <em>open in new tab</em> and Download. Binary types that are not viewable say so and point to Download. An HTML file opens as a page, with its scripts running in a sandbox that cannot reach your login or anything else in WikiKai; an attached SVG shows as plain text. The download is saved under the <em>original</em> filename even though the server stores the bytes under an opaque hash. The file also appears on the project's <strong>Files</strong> tab, and stays there, marked Unused, when no page shows it any more, until someone deletes it</li>
        <li><strong>Encrypted credential — <code>```secret</code> fence</strong> — keep a password, token or key file <em>inside</em> the document without ever storing it in the clear. The AI encrypts it with <code>seal_secret</code> (AES-256-GCM, key derived from a passphrase with PBKDF2-SHA256) and pastes the returned fence; the page holds only ciphertext, so <code>read_page</code>, search, revisions and exports never see the value. Renders as a small <strong>🔒 label</strong> button. Click it, type the key, and the text is decrypted <em>in your browser</em> — the key never leaves it (only on a plain-http address without WebCrypto does the portal fall back to a server-side decrypt). <strong>Copy</strong> puts it on the clipboard, <strong>Hide</strong> locks it again. A wrong key fails loudly instead of showing garbage. The optional <em>hint</em> reminds you which key to use</li>
        <li><strong>Interactive checkboxes</strong> — write a GFM task list <code>- [ ] item</code> / <code>- [x] item</code> anywhere a markdown list goes; the renderer turns each into a real clickable checkbox. <strong>Plain markdown tables work too</strong> — drop <code>[ ]</code> or <code>[x]</code> anywhere inside any cell (start, middle, multiple per cell) and each becomes a live checkbox sharing the same task-index counter. Wrap a literal <code>`[x]`</code> in backticks if you want to keep it as text. Raw <code>&lt;input type="checkbox"&gt;</code> markup inside <code>html-embed</code> is also clickable. <em>Clicking a box writes back to the source immediately</em> (page version bumped, revision snapshot, FTS reindexed). AI flips them via the <code>toggle_task</code> MCP tool — e.g. "tick task 3 on this page"</li>
        <li><strong>Table cell colours</strong> — start a cell with <code>{`{bg=green}`}</code> for its background and/or <code>{`{fg=red}`}</code> for its text, e.g. <code>{`| {bg=amber fg=red} Needs fix |`}</code>. Colours: <code>red</code> <code>green</code> <code>amber</code> <code>blue</code> <code>cyan</code> <code>purple</code> <code>gray</code> — theme colours, so they read well in light and dark mode. <code>color=</code> works as <code>fg=</code>; header cells take them too. The marker only counts at the very start of a cell with a known key and colour, so other text in braces such as <code>{`{id}`}</code> stays as written</li>
        <li><strong>Line breaks in a table cell</strong> — a cell must stay on one source line, so write <code>{`<br>`}</code> where the line should break, e.g. <code>{`| Chiang Mai<br>Chiang Rai |`}</code>. <code>{`<br/>`}</code>, <code>{`<br />`}</code>, <code>{`</br>`}</code> and <code>{`&#10;`}</code> work too. Only inside table cells — in <code>code</code> and outside tables <code>{`<br>`}</code> stays as written</li>
        <li><strong>Images in HTML embed</strong> — alternatively, write <code>&lt;img src="/img/..." /&gt;</code> (or any external URL) inside an <code>html-embed</code> block when the image needs to sit beside text in a custom flex/grid layout. External URLs are also OK but only internal <code>/img/</code> paths are recoverable + visible to <code>get_image</code></li>
        <li><strong>Block ids <code>@N</code> + captions</strong> — every rich block (mermaid / chart / chart-grid / stats / steps / html-embed / images) gets a globally-unique id, shown as a small pill in the block's corner. Click to open a small menu — copy <code>@N</code> or jump straight into the editor at this block. <strong>Plain markdown tables</strong> also get an id via a trailing <code>{`{@N}`}</code> line. Each annotation can carry an optional <strong>caption</strong>: <code>{`{@123 "Architecture: API → DB"}`}</code> — renders as small italic text below the block (like an HTML <code>&lt;figcaption&gt;</code>) and lets AI answer "what is @123?" cheaply via <code>get_block({"{ id, summary: true }"})</code></li>
        <li><strong>Tables and code blocks</strong> — standard markdown plus Shiki syntax highlighting</li>
        <li><strong>Heading anchors</strong> — hover a heading to reveal <code>#</code> for copying a deep link to that section</li>
      </ul>

      <h3>Creating new content</h3>
      <p>
        This portal <strong>receives content via MCP</strong> — there is no "Create new" button in
        the UI. Documents are created by an MCP client (e.g. Claude Code, Claude Desktop). See the{" "}
        <em>MCP</em> tab for details.
      </p>

      <h3>Per-project permissions</h3>
      <p>
        Admins can grant each user <code>view</code> or <code>edit</code> access to specific
        projects via <strong>Manage users</strong> → pick the user → <strong>Project access</strong> tab
        (filter the list, set None / View / Edit per project, then Save access). Users without a grant
        see nothing in that project — the sidebar, search, and the MCP API all filter to what they
        are allowed to see. Admins have full access to all projects automatically.
      </p>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
// USER GUIDE — Thai
// ═══════════════════════════════════════════════════════════════
function UserGuideTh() {
  return (
    <div className="help-content">
      <h2>WikiKai — คู่มือใช้งาน</h2>
      <p>
        Portal สำหรับเปิดดู <strong>knowledge</strong> — แต่ละ knowledge เป็นเอกสาร 1 เรื่อง
        ประกอบด้วยหลาย <strong>page</strong> (tab) เก็บเนื้อหา markdown พร้อม Mermaid diagram, Chart.js
        และ stats card
      </p>

      <h3>โครงสร้างหน้าจอ</h3>
      <ul>
        <li><strong>Sidebar ซ้าย</strong> — รายการ knowledge ทั้งหมด, group ตาม project, เรียงตามล่าสุดอัปเดต</li>
        <li><strong>Content ขวา</strong> — tab strip ของ page + เนื้อหา markdown</li>
        <li><strong>Search box</strong> ด้านบน — กรอง sidebar ด้วย title/tag (ตัวอักษรเดียวก็ได้), หรือ full-text search เนื้อหาทุก page เมื่อพิมพ์ ≥ 3 ตัวอักษร. พิมพ์เป็นประโยคได้เลย — ระบบให้น้ำหนักคำตามความหายาก คำที่บอกว่าคุณหาอะไรจึงเป็นตัวตัดสินอันดับ ส่วนคำเชื่อมไม่กินที่. ไทย/อังกฤษ/ผสมได้ และถามไทยก็เจอเอกสารที่เขียนเป็นอังกฤษ</li>
      </ul>

      <h3>สัญลักษณ์ id — &amp; กับ #</h3>
      <p>ใช้สัญลักษณ์ต่างกันเพื่อไม่ให้สับสนเมื่อเลขซ้ำกัน:</p>
      <table>
        <thead><tr><th>สัญลักษณ์</th><th>หมายถึง</th><th>เจอที่ไหน</th></tr></thead>
        <tbody>
          <tr><td><code>&amp;N</code></td><td>knowledge id (เอกสารทั้งเล่ม / หัวข้อใหญ่)</td><td>badge ใน sidebar, header, info popover</td></tr>
          <tr><td><code>#N</code></td><td>page id (tab ใน document)</td><td>tab strip, แถว meta บรรทัด 2, ผลลัพธ์ search</td></tr>
        </tbody>
      </table>
      <p>
        ตัวอย่าง: <code>&amp;3 #12</code> = page id 12 ที่อยู่ใน knowledge id 3.
        URL ใช้รูปแบบเดียวกัน — <code>&amp;</code> อยู่ใน path, <code>#</code> อยู่ใน fragment:
        <code>/&amp;3/#12:42</code>
      </p>

      <h3>การนำทาง</h3>
      <table>
        <thead><tr><th>การกระทำ</th><th>วิธี</th></tr></thead>
        <tbody>
          <tr><td>เลือก knowledge</td><td>คลิกใน sidebar</td></tr>
          <tr><td>สลับ page</td><td>คลิก tab ด้านบนเนื้อหา</td></tr>
          <tr><td>จัดลำดับ / ย้าย page</td><td>จับ handle ลาก (⋮⋮ โผล่เมื่อ hover ใน sidebar) → ลาก <strong>ขึ้น/ลง</strong> เพื่อจัดลำดับใน topic เดิม หรือวาง <strong>บน topic อื่น</strong> เพื่อย้าย page ไปที่นั่น (ต่อท้าย page ของ topic นั้น). topic เป้าหมายจะ highlight ตอน hover</td></tr>
          <tr><td>เพิ่ม knowledge / page</td><td>เอาเมาส์ชี้ที่ <strong>หัว project</strong> ใน sidebar → คลิก<strong>ป้ายเลข project</strong> → <Kbd>New knowledge</Kbd> เพื่อสร้าง knowledge ใหม่ใน project นั้น (เมนูเดียวกันใช้ copy id, เปิดเฉพาะ project นี้ หรือเปลี่ยนชื่อ project). ส่วนการเพิ่ม <strong>page</strong> ให้คลิก badge <code>&amp;N</code> (ที่แถว topic ใน sidebar หรือ topbar) → <Kbd>Add page</Kbd>. ทั้งคู่จะถามชื่อก่อน แล้วเปิดรายการใหม่ให้</td></tr>
          <tr><td>กรอง sidebar ตาม project</td><td>คลิกปุ่ม <Kbd>⏷ ทุก project</Kbd> ติดกับโลโก้ <strong>WikiKai</strong> มุมซ้ายบนของ topbar → ติ๊ก / เอาออก. ใน dialog มี input ด้านบน + ปุ่ม <Kbd>+ เพิ่ม</Kbd> สำหรับสร้าง project ว่าง (โผล่ใน picker ทันที — รอย้าย knowledge เข้าไป). ปุ่ม 🗑 ลบ project + knowledge ในนั้นทั้งหมด (ต้องพิมพ์ชื่อยืนยัน)</td></tr>
          <tr><td>เพิ่ม / แก้ tags ของ knowledge</td><td>คลิก badge <code>&amp;N</code> ของ knowledge → <Kbd>จัดการ tags</Kbd> (อยู่ก่อน <Kbd>Edit knowledge name</Kbd>) แล้วจัดการใน dialog: พิมพ์ tag + Enter, วางหลาย tag คั่นด้วย comma, เลือก suggestion หรือกด <Kbd>×</Kbd> เพื่อลบ. ใน info popover <Kbd>i</Kbd> ก็มี editor ชุดเดียวกัน. Tags แสดงเป็น chips ใน sidebar และช่อง filter ค้นด้วยชื่อ tag ได้. จำกัด 20 tags ต่อ knowledge, tag ละไม่เกิน 60 ตัวอักษร</td></tr>
          <tr><td>กรอง sidebar ด้วย tags</td><td>คลิกปุ่มรูป tag ซึ่งอยู่ก่อนปุ่ม <Kbd>Show archived only</Kbd> → ค้นหาและติ๊ก tags ที่ต้องการ. Topic จะแสดงเมื่อมี tag <strong>ใด tag หนึ่ง</strong> ที่เลือก. Tags ที่กำลังกรองจะแสดงเป็น chips ในบรรทัดถัดไป กด <Kbd>×</Kbd> เพื่อลบทีละ tag หรือ <Kbd>Clear</Kbd> เพื่อล้างทั้งหมด</td></tr>
          <tr><td>Star topic สำคัญ</td><td>ชี้ที่รายการใน sidebar แล้วคลิกดาว หรือปุ่มดาวก่อน <Kbd>i</Kbd> ใน header. ปุ่มดาวข้างช่อง filter ใน sidebar ใช้กรองให้เห็นเฉพาะ topic ที่ star ไว้. ค่า star เก็บใน localStorage ของ browser นี้ ไม่ใช่ metadata ที่แชร์กับคนอื่น</td></tr>
          <tr><td>ไอคอนของ project</td><td>ชี้ที่ชื่อ project ใน sidebar คลิกป้ายเลข แล้วเลือก <Kbd>Change icon</Kbd>. ค้นเป็นภาษาอังกฤษแล้วคลิกไอคอนที่ต้องการ หรือกด <Kbd>Remove icon</Kbd> เพื่อกลับไปใช้รูปโฟลเดอร์. หรือบอก AI เช่น "ใส่ icon ที่เหมาะกับชื่อให้ทุก project". ทุกคนที่มีสิทธิ์ edit ใน project เปลี่ยนได้ และทุกคนเห็นไอคอนเดียวกัน</td></tr>
          <tr><td>ปฏิทินของ project</td><td>คลิกไอคอนปฏิทินทางขวาของชื่อ project ใน sidebar. หน้าปฏิทินรายเดือนจะแสดงแทนพื้นที่เอกสาร แต่ละวันแสดง knowledge ที่มี page ถูกสร้างหรือแก้ในวันนั้น (ตัดวันตามเวลาของ browser). ตัวเลขท้ายชื่อคือจำนวน page ของวันนั้น — เป็นสีเขียวถ้ามีการสร้าง page ใหม่. <Kbd>Show pages</Kbd> จะแสดงรายการ page ในช่องวันด้วย: <strong>+</strong> สร้าง, <strong>✎</strong> แก้ไข, <code>×N</code> จำนวนครั้งที่เปลี่ยนในวันนั้น. ปุ่ม <Kbd>+ Created</Kbd> และ <Kbd>✎ Edited</Kbd> (เปิดทั้งคู่เป็นค่าเริ่มต้น) ใช้กรองช่องวัน รายการของวัน และตัวเลขสรุปของเดือน ให้เหลือเฉพาะ page ที่สร้างใหม่ หรือเฉพาะที่แก้ไข — page ที่สร้างแล้วแก้ต่อในวันเดียวกันนับเป็นการสร้าง 1 ครั้งฝั่ง Created และนับเฉพาะจำนวนครั้งที่แก้ฝั่ง Edited. browser จะจำค่าที่เลือกไว้. คลิกวันเพื่อดูรายการทั้งหมด คลิกชื่อเพื่อเปิด และใช้ <Kbd>‹</Kbd> <Kbd>›</Kbd> / <Kbd>Today</Kbd> เปลี่ยนเดือน. ข้อมูลมาจาก activity log — page ที่ถูกลบไปแล้วจะไม่แสดง</td></tr>
          <tr><td>งานของ project</td><td>สลับมุมมองได้จากแถบด้านบนข้าง Search หรือกาง project ใน sidebar เพื่อดูไอคอนใต้ชื่อ ซึ่งเปิดแท็บ <strong>Board</strong>, <strong>Tasks</strong>, <strong>Gantt</strong>, <strong>Notes</strong> และ <strong>Files</strong> ของ project นั้น ไอคอนเป็นสีน้ำเงินเมื่อแท็บนั้นมีรายการ และเป็นสีเทาเมื่อว่าง โดยไม่นับงานและโน้ตที่ archive แล้ว ลากการ์ดเพื่อเปลี่ยนสถานะหรือลำดับคิว โดยลำดับบนบอร์ดคือลำดับที่ agent จะหยิบงาน เพิ่มงานได้จากช่องใต้ <Kbd>Todo</Kbd> บน Board หรือช่องด้านบนของแท็บ Tasks ซึ่งจะเข้า Todo ของ module ที่เลือกไว้ หรือ module แรกของ project เมื่อเลือก <Kbd>All</Kbd> คลิกวันบน Calendar เพื่อเพิ่มงานของวันนั้น และคลิกชื่องานเพื่อเปิดดู งานที่มีวันเริ่มหรือวันครบกำหนดจะขึ้นบนปฏิทิน และงานที่เลยกำหนดจะเป็นสีแดง ไอคอนปฏิทินอยู่ทางขวาของชื่อ project เสมอ โดยมีสีตามกฎของตัวเอง คือเป็นสีแดงเมื่อมีงานค้างที่เลยกำหนด สีส้มเมื่อมีงานค้างอยู่ระหว่างวันเริ่มถึงวันครบกำหนด สีเขียวเมื่อวันครบกำหนดยังมาไม่ถึงหรือทุกงาน done แล้ว และสีน้ำเงินเมื่องานค้างไม่มีวันครบกำหนดเลย งานที่ไม่มีวันเริ่มจะนับเริ่มจากวันครบกำหนด ซ่อนงานได้ด้วยการ archive ส่วนการลบงานที่ archive แล้วทำได้เฉพาะ admin</td></tr>
          <tr><td>Gantt และ milestone</td><td>แท็บ <strong>Gantt</strong> แสดงงานเป็นแถบตั้งแต่วันเริ่มถึงวันครบกำหนด ลากแถบเพื่อย้าย หรือลากปลายด้านใดด้านหนึ่งเพื่อเปลี่ยนวันนั้น งานที่ยังไม่มีวันให้คลิกช่องว่างในแถวของงานนั้นเพื่อกำหนดเป็นวันที่คลิก เลือกมุมมอง Day, Week หรือ Month และจัดกลุ่มตาม module หรือ milestone ได้ กด <Kbd>+</Kbd> ในแถว Milestones เพื่อเพิ่ม <strong>milestone</strong> ซึ่งเป็นวันสำคัญที่แสดงเป็นรูปข้าวหลามตัด ลากเพื่อเปลี่ยนวัน หรือคลิกเพื่อเปลี่ยนชื่อ ทำเครื่องหมายว่าถึงแล้ว หรือลบ ส่วนงานเข้าร่วม milestone ได้จากช่อง Milestone เมื่อเปิดงาน และ milestone จะนับให้ว่างานเสร็จแล้วกี่รายการ</td></tr>
          <tr><td>Notes</td><td>แท็บ <strong>Notes</strong> เก็บโน้ตสั้น ๆ ของ project แบบ Google Keep พิมพ์ที่ <Kbd>Take a note…</Kbd> ด้านบน หรือกดไอคอน checkbox เพื่อสร้างรายการ แล้วคลิกที่อื่นเพื่อบันทึก คลิกการ์ดเพื่อแก้ไข ระบบจะบันทึกเองเมื่อหยุดพิมพ์ครู่หนึ่ง ชี้ที่การ์ดเพื่อเลือกสี ปักหมุด archive หรือย้ายไปถังขยะ ลากการ์ดเพื่อจัดลำดับ ช่องค้นหากับปุ่ม label ใช้กรองรายการ โน้ตในถังขยะจะอยู่จนกว่าจะมีคนกด Delete forever และทุกคนที่มีสิทธิ์ edit ใน project จะเห็นและแก้โน้ตชุดเดียวกัน AI ก็ค้นหา อ่าน เพิ่ม และแก้โน้ตได้ผ่าน MCP</td></tr>
          <tr><td>Files</td><td>แท็บ <strong>Files</strong> แสดงไฟล์ทั้งหมดของ project พร้อมพื้นที่ที่ใช้ ไฟล์ที่แนบในเอกสารหรืองานจะเข้ามาในรายการเอง โดยไฟล์ของเอกสารอยู่ใน <Kbd>Documents</Kbd> แยกโฟลเดอร์ตามเอกสาร เพิ่มไฟล์อื่นได้ด้วยปุ่ม <Kbd>Upload</Kbd> หรือลากมาวางบนรายการ (ไฟล์ละไม่เกิน 50MB) และจัดเป็นโฟลเดอร์ด้วย <Kbd>New folder</Kbd> กรองได้ด้วย <Kbd>Images</Kbd>, <Kbd>Video</Kbd>, <Kbd>PDF</Kbd>, <Kbd>Other</Kbd> หรือ <Kbd>Unused</Kbd> (ไฟล์ที่ไม่มีที่ไหนใช้) หรือค้นจากชื่อ โดยหาในโฟลเดอร์ที่เปิดอยู่และโฟลเดอร์ย่อย คลิกไฟล์เพื่อเปิดดู ดูรายละเอียดและที่ที่ใช้ไฟล์นั้น ดาวน์โหลด หรือคัดลอกไปวางในเอกสาร ติ๊กเลือกไฟล์หรือโฟลเดอร์เพื่อเปลี่ยนชื่อ ย้าย หรือลบ การย้ายและเปลี่ยนชื่อไม่ทำให้ลิงก์ในเอกสารเสีย ไฟล์ที่ยังใช้อยู่จะลบไม่ได้ ส่วนไฟล์ที่ไม่ได้ใช้จะอยู่จนกว่าจะมีคนลบ</td></tr>
          <tr><td>Apps</td><td>สั่ง AI ให้ทำ mockup, infographic ที่กดเล่นได้ หรือเครื่องมือเล็ก ๆ แล้ว AI จะสร้างให้จากไฟล์ HTML, JavaScript และ CSS โดยเก็บไว้ที่แท็บ <strong>Files</strong> กรองด้วย <Kbd>Apps</Kbd> แล้วคลิกเพื่อเปิดใช้ ด้านข้างมีลิงก์ถาวร (<code>/app/12</code>) ปุ่ม <Kbd>Copy for a document</Kbd> ที่ที่ใช้ app นั้น และทุกเวอร์ชัน ซึ่งเปิดดูหรือกด <Kbd>Restore</Kbd> กลับไปใช้ได้ เมื่อวางในเอกสาร app จะใช้งานได้ในหน้านั้นเลย รวมถึงหน้าที่แชร์แบบสาธารณะ ลากขอบล่างเพื่อปรับความสูง app เข้าถึงการ login หรือข้อมูลใน WikiKai ไม่ได้ และสิ่งที่กรอกไว้จะหายเมื่อโหลดหน้าใหม่</td></tr>
          <tr><td>Notes บนมือถือ</td><td>เปิด <code>/notes</code> เพื่อดูโน้ตของ project โดยไม่มีส่วนเอกสาร แท็บ Calendar, Tasks, Board, Gantt และ Files ยังกดไปได้ทันที อยู่บนแถบด้านบนของจอ แตะชื่อ project เพื่อเปลี่ยน project และครั้งหน้าจะเปิด project ล่าสุดให้เอง ใช้ <strong>Add to Home Screen</strong> ของ browser ในหน้านี้เพื่อเก็บไว้เป็นแอป</td></tr>
          <tr><td>คำอธิบายบอร์ด</td><td>บรรทัดเหนือ Board และรายการ Tasks บอกวิธีทำงานกับบอร์ดนั้น ทั้งคนและ AI อ่านชุดเดียวกัน โดย AI จะได้ข้อความเต็มทุกครั้งที่ดูรายการงานหรือเปิดงาน คลิกบรรทัดเพื่อแก้ เขียนกี่บรรทัดก็ได้ แล้วคลิกที่อื่นเพื่อบันทึก แต่ละ module มีของตัวเอง ส่วนของ <strong>General</strong> มีผลกับทุกบอร์ด หน้า General จึงแสดงของทุก module และ module อื่นจะแสดงของ General คู่กับของตัวเอง สั่งให้ AI เขียนให้ได้ เพื่อให้ session ต่อ ๆ ไปเข้าใจตรงกัน ถ้ามีคนอื่นแก้ระหว่างที่คุณกำลังพิมพ์ ข้อความของคุณจะยังอยู่บนหน้าจอจนกว่าจะเลือกว่าจะใช้ของใคร</td></tr>
          <tr><td>Comment ในงาน</td><td>เปิดงานแล้วกด <Kbd>Comments</Kbd> ด้านบน หรือเลื่อนลงมา เพื่อเพิ่ม comment ได้เรื่อย ๆ อันใหม่สุดอยู่บนสุด เขียนเป็น markdown ได้ และกด <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd> เพื่อส่ง แต่ละอันบอกว่าใครเขียนและเมื่อไร ถ้า agent เขียนแทนคนนั้นจะมีป้าย <strong>AI</strong> และการ์ดบนบอร์ดจะบอกจำนวน comment Agent ใช้ที่นี่รายงานความคืบหน้าและสิ่งที่พบ และได้อ่าน comment ล่าสุดเมื่อเปิดงาน Comment บันทึกแยกจากตัวงาน จึงไม่ชนกับคนที่กำลังแก้งานเดียวกัน คุณแก้หรือลบของตัวเองได้ รวมถึงที่ agent ของคุณเขียน ส่วน admin ลบของใครก็ได้ และการค้นหาจะหางานจากข้อความใน comment ด้วย</td></tr>
          <tr><td>Module และ column</td><td><strong>Module</strong> คือบอร์ดแยกภายใน project เลือกได้จากแถบใต้แท็บ และกด <Kbd>+</Kbd> เพื่อเพิ่ม ส่วนแท็บ Tasks กับ Calendar เลือก <Kbd>All</Kbd> เพื่อดูทุก module ได้ ชื่อ module จะมีสีตามกฎเดียวกับไอคอนปฏิทิน โดยคิดจากงานของ module นั้นเอง และตัวเลขคือจำนวนงานที่ยังไม่ done เมนู <Kbd>⋯</Kbd> ของ module ใช้เปลี่ยนชื่อ ย้ายตำแหน่ง หรือลบ โดยลบได้เมื่อไม่มีงานเหลือ (รวมงานที่ archive) ส่วน General ลบไม่ได้ เพราะคำอธิบายของมันมีผลกับทุกบอร์ด ปุ่ม <Kbd>+ Add column</Kbd> ใช้เพิ่ม column ของคุณเอง ซึ่งผูกกับ status เดียวตลอด ส่วน column หลักทั้ง 4 (Todo, Doing, Review, Done) มีไอคอนกุญแจและสีของตัวเอง เปลี่ยนชื่อหรือลบไม่ได้ เมื่อลบ column ที่เพิ่มเอง การ์ดจะย้ายไป column หลักของ status เดียวกัน Agent หยิบงานจาก Todo หลักเท่านั้น column อย่าง Backlog จึงใช้พักงานที่ยังไม่พร้อมได้</td></tr>
          <tr><td>ย้าย knowledge ไปอีก project</td><td>เปิด info popover (<Kbd>i</Kbd>) → คลิกแถว <strong>project</strong> → ช่อง input พร้อม autocomplete project ที่มี. พิมพ์ชื่อ project เดิม หรือชื่อใหม่ก็ได้, Enter = บันทึก, Esc = ยกเลิก. เว้นว่าง = ถอด project ออก</td></tr>
          <tr><td>ดูข้อมูล (session, tokens, prompt)</td><td>คลิกปุ่ม <Kbd>i</Kbd> ด้านซ้ายของ title</td></tr>
          <tr><td>เมนู knowledge (คัดลอก / เพิ่ม page / tags / แก้ชื่อ / แชร์ / ลบ)</td><td>คลิก badge <code>&amp;N</code> — ที่ topbar <strong>หรือ</strong> ที่แถว topic ใน sidebar — เปิดเมนูเดียวกัน: คัดลอก id, คัดลอกเนื้อหา, เพิ่ม page, แชร์, จัดการ tags, แก้ชื่อ, ลบ</td></tr>
          <tr><td>แชร์ topic แบบ public (ไม่ต้องล็อกอิน)</td><td>คลิก badge <code>&amp;N</code> → <Kbd>Share…</Kbd> เพื่อเปิด <strong>ลิงก์ public อ่านอย่างเดียว</strong> (<code>/share/&lt;token&gt;</code>). ใครมีลิงก์ก็เปิดอ่านได้โดยไม่ต้องล็อกอิน และแก้ไขไม่ได้. บนจอ desktop หรือ tablet แนวนอนจะมีรายการ page อยู่ด้านซ้ายเหมือนโหมดปกติ ส่วนจอแคบกว่านั้นใช้ dropdown เลือกหน้าแทน. diagram / chart / รูปภาพ ยังคลิกได้ — เปิดหน้าต่างขยายและ lightbox แบบเดียวกับตอนล็อกอิน. topic ที่แชร์อยู่จะมีไอคอนรูปโซ่ต่อจาก badge <code>&amp;N</code> ทั้งใน sidebar และ topbar จึงกวาดตาดูได้ทันทีว่าเอกสารไหนเป็น public — คลิกไอคอนเพื่อเปิดหน้าต่างนี้อีกครั้ง. คัดลอก, สร้างลิงก์ใหม่ (ลิงก์เดิมใช้ไม่ได้), หรือปิดการแชร์ ได้จากหน้าต่างเดียวกัน. ต้องมีสิทธิ์ edit ใน project ของ topic นั้น</td></tr>
          <tr><td>ใส่รหัสให้ลิงก์แชร์</td><td>ในหน้าต่างแชร์เดียวกัน ตรงหัวข้อ <strong>ใครเปิดลิงก์ได้</strong> เลือก <em>ต้องใส่ user + password ก่อนอ่าน</em> แทน <em>เปิดได้เลย</em>. จากนั้นเพิ่ม <strong>user สำหรับลิงก์นี้</strong> ได้กี่คนก็ได้: ตั้ง user, password, และจำนวนวันก่อนหมดอายุ (ไม่บังคับ) — พิมพ์เลขวันแล้วหน้าต่างจะบอกทันทีว่าหมดอายุวันเดือนปีและเวลาอะไร (เว้นว่าง = ไม่หมดอายุ, ไม่มีเพดานจำนวนวัน). คนที่เปิดลิงก์จะเห็นฟอร์มใส่ user/password ก่อน — ใส่ถูกแล้วอ่านได้บน browser นั้นนานสุด 30 วันหรือจนกว่า user จะหมดอายุ และมีปุ่มออกจากระบบที่ header. user ที่หมดอายุแล้วยังอยู่ในรายการแบบจางพร้อมป้าย <em>หมดอายุแล้ว</em> ให้เห็นว่าต้องต่ออายุใคร; ลบ user ตัวไหนก็จะเข้าไม่ได้ทันที. user เหล่านี้ใช้ได้กับ topic นี้เท่านั้น — ไม่ใช่บัญชีระบบ และเห็นอย่างอื่นไม่ได้. สลับกลับเป็น <em>เปิดได้เลย</em> ได้ตลอด โดย user ที่ตั้งไว้ยังเก็บอยู่</td></tr>
          <tr><td>ใส่ caption ให้ภาพหรือ block</td><td>diagram / chart / card เก็บ caption ไว้ใน annotation <code>{'{'}@N "…"{'}'}</code> ส่วนภาพใช้ <strong>ข้อความ alt</strong> คือส่วน <code>![…]</code> นั่นเอง. เช่น <code>![หน้าดึงข้อมูล Raw API](src "แท็บดึงข้อมูล — เลือก source / งวด แล้วกด Preview w=520")</code> caption ใต้ภาพคือ <em>หน้าดึงข้อมูล Raw API</em> ส่วน title slot ยังเป็น tooltip ตอนเอาเมาส์ชี้ ไว้ใส่คำอธิบายยาว ๆ. ภาพจะขึ้น caption ก็ต่อเมื่อ <strong>อยู่ลำพังในย่อหน้าของตัวเอง</strong> ภาพที่แทรกกลางประโยคไม่ขึ้น เพื่อไม่ให้ตัดเนื้อความขาดกลางย่อหน้า</td></tr>
          <tr><td>ย่อ/ขยาย diagram</td><td>เอาเมาส์ชี้ที่ diagram (Mermaid) แล้วลากที่ <strong>ขอบล่าง</strong> — diagram จะขยาย/ย่อตามความสูงที่เลือก ส่วนความกว้างไปตามสัดส่วนเอง ภาพจึงใหญ่/เล็กทั้งอัน. วิธีนี้ยังปลดเพดานความสูงเริ่มต้นที่ปกติจะตัด diagram สูง ๆ ทิ้งด้วย. ระหว่างลากจะมีป้ายเลขขนาด (px) ขึ้นข้างจุดที่ลาก — ภาพก็มีเหมือนกัน โดยบอกด้านที่กำลังลาก (ลากมุมจะบอกทั้งกว้าง × สูง). ดับเบิลคลิกที่ขอบเพื่อคืนขนาดปกติ. ต่างจากความกว้างคอลัมน์อ่านตรงที่ค่านี้ <strong>บันทึกลงในเอกสาร</strong> — ทุกคนที่เปิด รวมถึงคนที่เปิดผ่านลิงก์แชร์ จะเห็นขนาดเดียวกับที่คุณตั้ง</td></tr>
          <tr><td>ปรับความกว้างคอลัมน์อ่าน</td><td>ลากที่ <strong>ขอบขวาของบทความ</strong> เพื่อขยาย/ย่อ, ดับเบิลคลิกที่ขอบเพื่อคืนค่าเริ่มต้น. ค่าที่ปรับถูกจำไว้ใน browser นี้ และใช้ทั้งในโหมดปกติและลิงก์แชร์ public</td></tr>
          <tr><td>ค้นในเนื้อหา</td><td>พิมพ์ในกล่อง search ≥ 3 ตัวอักษร → คลิกผลลัพธ์ → เด้งไปบรรทัดนั้น. ถามเป็นประโยคได้ผลดีกว่าพิมพ์คีย์เวิร์ด. คำที่ตรงจะถูกไฮไลต์ในตัวอย่างข้อความ; ผลที่ติดป้าย <strong>partial</strong> คือตรงแค่บางส่วนของที่ถาม (ชี้เมาส์ดูว่าตรงคำไหน). หัวตารางบอกว่ากำลังดูกี่รายการจากทั้งหมดเท่าไหร่ งานและโน้ตที่ตรงจะแสดงอยู่เหนือเอกสาร คลิกเพื่อเปิดใน project ของมัน และพิมพ์ <code>T12</code> หรือ <code>N12</code> เพื่อไปที่งานหรือโน้ตนั้นทันที</td></tr>
          <tr><td>สลับ light/dark</td><td>คลิก <Kbd>☾</Kbd> / <Kbd>☀</Kbd></td></tr>
          <tr><td>Refresh</td><td>คลิก <Kbd>↻</Kbd></td></tr>
          <tr><td>ดูว่า AI กำลังทำอะไรอยู่</td><td>ป้ายเล็ก ๆ ถัดจาก <strong>โลโก้ WikiKai</strong> แสดงชื่อ <strong>MCP tool ที่ AI เรียกล่าสุด</strong> (เช่น <code>edit_section</code>) แบบ realtime — รวม tool ที่แค่อ่านด้วย ไม่ใช่เฉพาะตอนแก้ไข และถ้า AI เรียกผิด (ใส่ argument ผิด หรือเรียก tool ที่ไม่มี) ก็ยังขึ้นให้เห็น ไม่เงียบหายไป. ชื่อจะค้างไว้ <strong>30 วินาที</strong> หลังการเรียกครั้งสุดท้ายแล้วหายไป ดังนั้นถ้า topbar ว่าง = AI ไม่ได้ทำอะไรอยู่. เปิด tab ใหม่ระหว่างที่ AI ทำงานก็เห็นชื่อล่าสุดทันที</td></tr>
          <tr><td>เปิด help (หน้านี้)</td><td>คลิก <Kbd>?</Kbd></td></tr>
          <tr><td>ปิด dialog</td><td>กด <Kbd>Esc</Kbd> หรือคลิกข้างนอก</td></tr>
        </tbody>
      </table>

      <h3>URL deep-link (share ได้)</h3>
      <p>
        Knowledge อยู่ใน <strong>path</strong> (ใช้สัญลักษณ์ <code>&amp;</code>), page อยู่ใน
        <strong>fragment</strong> (หลัง <code>#</code>) — URL bar บอกตำแหน่งได้ในตัวเอง:
      </p>
      <table>
        <thead><tr><th>URL</th><th>เปิดที่ไหน</th></tr></thead>
        <tbody>
          <tr><td><code>/&amp;2</code></td><td>knowledge &amp;2, เปิด tab แรกอัตโนมัติ</td></tr>
          <tr><td><code>/&amp;2/#5</code></td><td>knowledge &amp;2, เปิด tab page #5</td></tr>
          <tr><td><code>/&amp;2/#5:42</code></td><td>knowledge &amp;2, page #5, scroll ใกล้บรรทัด 42</td></tr>
          <tr><td><code>/?calendar=7&amp;month=2026-09</code></td><td>ปฏิทินของ project id 7 เดือนกันยายน 2026 (ไม่ใส่ <code>month</code> = เดือนนี้)</td></tr>
          <tr><td><code>/?calendar=7&amp;view=notes&amp;note=3</code></td><td>โน้ตของ project id 7 พร้อมเปิดโน้ตหมายเลข 3</td></tr>
          <tr><td><code>/?calendar=7&amp;view=files&amp;folder=4&amp;file=9</code></td><td>ไฟล์ของ project id 7 ในโฟลเดอร์ 4 พร้อมเปิดไฟล์หมายเลข 9 (ไม่ใส่ <code>folder</code> = ชั้นบนสุด)</td></tr>
          <tr><td><code>/app/12</code></td><td>app หมายเลข 12 เต็มหน้าต่าง (<code>?version=3</code> = เปิดเวอร์ชันเก่า)</td></tr>
          <tr><td><code>/notes</code></td><td>หน้าโน้ตอย่างเดียวสำหรับมือถือ เปิด project ที่ใช้ล่าสุด</td></tr>
          <tr><td><code>/?calendar=7&amp;view=board&amp;module=2</code></td><td>บอร์ดของ module id 2 ใน project id 7 (ไม่ใส่ <code>module</code> แล้ว Board จะเปิด module แรก ส่วน Tasks กับ Calendar จะแสดงทั้งหมด)</td></tr>
          <tr><td><code>/?calendar=7&amp;view=board&amp;task=12</code></td><td>บอร์ดของ project id 7 พร้อมเปิดงาน T12 (<code>view</code> เป็น <code>list</code> สำหรับแท็บ Tasks, <code>board</code>, <code>gantt</code>, <code>notes</code> หรือ <code>files</code> ไม่ใส่ = ปฏิทิน)</td></tr>
          <tr><td colSpan={2} style={{ paddingTop: 8, color: "var(--text-3)" }}>URL รูปแบบเก่ายังใช้ได้:</td></tr>
          <tr><td><code>/#&amp;2/5:42</code></td><td>เทียบเท่า <code>/&amp;2/#5:42</code></td></tr>
          <tr><td><code>/#2/5:42</code></td><td>เทียบเท่า <code>/&amp;2/#5:42</code> (รูปแบบเดิมที่สุด)</td></tr>
        </tbody>
      </table>

      <h3>แก้ไข / ลบ</h3>
      <ul>
        <li><strong>Edit raw</strong> — แก้ markdown ทั้งหน้าในหน้าเดิม (raw .md) — เลือกข้อความในหน้าอ่านก่อนกด เพื่อเลื่อน โฟกัส และเลือกข้อความต้นฉบับให้ตรงกัน; ข้อความนั้นจะมีไฮไลต์สีอำพันและแถบที่ขอบซ้ายค้างไว้จนกว่าจะแก้ตรงนั้นหรือกด <Kbd>Esc</Kbd> คลิกที่อื่นแล้วก็ยังหาเจอ; Save แล้วระบบ render ใหม่ทันที</li>
        <li><strong>Delete page</strong> — ลบ page เดียว (page อื่นใน knowledge ยังอยู่)</li>
      </ul>

      <h3>ฟีเจอร์ในเนื้อหา</h3>
      <ul>
        <li><strong>Mermaid diagram</strong> — Flowchart, ER, Sequence, Gantt, State (render ฝั่ง browser, เปลี่ยน theme ตาม light/dark)</li>
        <li><strong>Chart.js</strong> — Bar, Line, Doughnut ฯลฯ (interactive, hover ดู tooltip). ใช้ <code>```chart</code> สำหรับ 1 กราฟ, หรือ <code>```chart-grid</code> รับ JSON array เพื่อแสดงหลายกราฟเรียงข้างกันแบบ responsive</li>
        <li><strong>Stats card</strong> — กล่องตัวเลขสำคัญ (สี: purple/blue/green/amber/red/cyan)</li>
        <li><strong>Step cards</strong> — <code>```steps</code> รับ JSON array ของ <code>{`{ title, body }`}</code> (body รองรับ markdown). เลขกลม auto-number ลอยอยู่บนหัว card, จัด grid อัตโนมัติ</li>
        <li><strong>HTML embed</strong> — <code>```html-embed</code> สำหรับ <em>เนื้อหายืดหยุ่น</em>: ตารางที่ตกแต่งได้เต็มที่ (สีพื้นแถว, col-span, sticky header), การ์ด/grid layout เอง, SVG inline, <code>&lt;details&gt;</code>, iframe. ใช้ inline <code>style</code> + <code>&lt;style&gt;</code> scoped + class ได้ทุกอย่าง. <code>&lt;script&gt;</code> ไม่ทำงานโดยดีไซน์</li>
        <li><strong>App — <code>```app</code> fence</strong> — เปิด app ของ project ให้ใช้ในหน้าเอกสาร: <code>{`{"src": "/app/12", "height": 480}`}</code> สำหรับสิ่งที่ block ด้านบนทำไม่ได้ เช่น mockup ที่กดดูได้ เครื่องคิดเลข หรือกราฟที่ปรับดูเองได้ มี ECharts, D3, Mermaid, React, React Flow, Tailwind ให้ในตัว ส่วน library อื่นโหลดจาก CDN ได้</li>
        <li><strong>Inline image (แนะนำ)</strong> — ภาพที่ <code>add_image</code> อัปโหลดแล้วใช้ <code>/img/&lt;hash&gt;.&lt;ext&gt;</code> ฝังด้วย <code>![alt](/img/…)</code>: ใน paragraph, list item, หรือ cell ของ markdown table. ขนาดผ่าน title slot — <code>![alt](src "WxH")</code> / <code>"Wx"</code> / <code>"xH"</code> / <code>"caption w=300 h=200"</code>. <strong>Drag ขอบขวา/ล่าง/มุมล่างขวา</strong> ของภาพเพื่อปรับขนาด — ค่าใหม่ persist กลับ title slot ทันที. <strong>คลิกที่ภาพ</strong> เพื่อเปิด lightbox เต็มจอ. Aspect ratio รักษาเสมอ (max-* + auto)</li>
        <li><strong>Image gallery (<code>```images</code> fence)</strong> — ใช้เฉพาะกรณีอยากได้ thumbnail grid 4+ ภาพเรียงกัน. JSON array <code>{`{ src, alt?, caption? }`}</code>; คลิก thumbnail → lightbox. ถ้า 1–3 ภาพ ใช้ markdown ปกติด้านบนดีกว่า (มี lightbox + resize handle อยู่แล้ว)</li>
        <li><strong>การอัปโหลดภาพ (สำหรับ AI)</strong> — AI เรียก <code>get_upload_url</code> แล้วส่งไฟล์ด้วย <code>curl --data-binary @shot.png '&lt;image_url&gt;'</code> ไฟล์จึงไปจาก disk ถึง server โดยไม่ผ่านโมเดล. ไม่รับการอัปโหลดแบบ base64 เพราะการพิมพ์รูปออกมาเป็นข้อความเปลือง token มาก. ไฟล์ที่อยู่บนเครื่อง server อยู่แล้วใช้ <code>add_image({`{ path }`})</code> ได้ (ปิดไว้จนกว่า server จะตั้ง <code>WIKIKAI_IMAGE_IMPORT_ROOTS</code>). ผลลัพธ์มีบรรทัด <code>markdown</code> พร้อมใช้ ที่เป็น path เช่น <code>/img/&lt;hash&gt;.png</code> — ไม่มีโดเมน เอกสารจึงย้ายโดเมนได้ — และมี <code>warnings</code> เมื่อรูปจะดูไม่คม: screenshot ควรเป็น PNG ที่ถ่ายความละเอียด 2x. ตอน AI ดูรูปด้วย <code>get_image</code> จะได้รุ่นย่อด้านยาวไม่เกิน 1280px ซึ่งยังอ่านตัวหนังสือใน screenshot ได้แต่ใช้ token น้อยลงมาก; ต้นฉบับไม่ถูกแก้ และขอต้นฉบับได้ด้วย <code>original: true</code></li>
        <li><strong>แนบไฟล์ — <code>```file</code> fence</strong> — ไฟล์อะไรก็ได้ที่ให้ดาวน์โหลด (PDF, CSV, XLSX, ZIP, …). AI อัปโหลดด้วย <code>add_file</code> แล้ววาง fence ที่ได้กลับมา: JSON <code>{`{ src, name, size_bytes, mime, description? }`}</code> (หรือ array ถ้าหลายไฟล์). แสดงเป็นการ์ดพร้อมชื่อไฟล์ ขนาด ชนิด คำอธิบาย ปุ่ม <strong>View</strong> และปุ่ม <strong>Download</strong>. View เปิด dialog ใหญ่ในแอป: รูป, PDF, เสียง, วิดีโอ แสดงตรง ๆ และไฟล์ text <em>ทุกชนิด</em> (CSV, JSON, .http, .sql, .yaml หรือไม่มีนามสกุลก็ได้ — server ตรวจจาก bytes) แสดงเป็นข้อความอ่านได้ทันที; ใน dialog มีปุ่ม <em>เปิดใน tab ใหม่</em> และ Download ด้วย. ไฟล์ binary ที่เปิดดูไม่ได้จะบอกให้ Download แทน. ไฟล์ HTML เปิดเป็นหน้าเว็บได้เลย โดยสคริปต์ในไฟล์รันอยู่ใน sandbox ที่เข้าถึงการ login หรือข้อมูลอื่นใน WikiKai ไม่ได้ ส่วน SVG ที่แนบเป็นไฟล์จะแสดงเป็นข้อความ; ไฟล์ที่โหลดออกไปได้ชื่อ <em>เดิม</em> แม้ server จะเก็บด้วยชื่อ hash ที่เดาไม่ได้. ไฟล์จะขึ้นที่แท็บ <strong>Files</strong> ของ project ด้วย และเมื่อไม่มีหน้าไหนใช้แล้วจะยังอยู่ที่นั่นโดยขึ้นว่า Unused จนกว่าจะมีคนลบ</li>
        <li><strong>เก็บ credential เข้ารหัส — <code>```secret</code> fence</strong> — เก็บรหัสผ่าน token หรือ key file ไว้<em>ในเอกสาร</em>โดยไม่มีข้อความจริงอยู่ในไฟล์เลย. AI เข้ารหัสด้วย <code>seal_secret</code> (AES-256-GCM, key จาก passphrase ผ่าน PBKDF2-SHA256) แล้ววาง fence ที่ได้; หน้าเก็บแค่ ciphertext ดังนั้น <code>read_page</code>, search, revision และ export ไม่มีทางเห็นค่าจริง. แสดงเป็นปุ่มเล็ก ๆ <strong>🔒 label</strong> — กดแล้วใส่ key ข้อความจะถูกถอดรหัส<em>ในเบราว์เซอร์ของคุณ</em> key ไม่ถูกส่งไปไหน (เฉพาะกรณีเปิดผ่าน http ธรรมดาที่ไม่มี WebCrypto portal จึงส่งให้ server ถอดให้). ปุ่ม <strong>Copy</strong> คัดลอก, <strong>Hide</strong> ล็อกกลับ. ใส่ key ผิดจะฟ้องทันที ไม่โชว์ข้อความมั่ว. ใส่ <em>hint</em> ไว้เตือนว่าใช้ key ไหนได้</li>
        <li><strong>Interactive checkbox</strong> — เขียน GFM task list <code>- [ ] item</code> / <code>- [x] item</code> ใน list ปกติ; renderer แปลงเป็น checkbox จริงคลิกได้. <strong>ตาราง markdown ปกติก็ได้</strong> — ใส่ <code>[ ]</code> หรือ <code>[x]</code> ที่ไหนก็ได้ใน cell (ต้น, กลาง, หลายอันใน cell เดียว) — ทุกอันเป็น checkbox คลิกได้ใช้ task-index counter เดียวกัน. อยากให้เป็น text จริงให้ใส่ backtick ครอบ — เช่น <code>`[x]`</code>. <code>&lt;input type="checkbox"&gt;</code> ใน <code>html-embed</code> ก็คลิกได้. <em>คลิกแล้ว save กลับ markdown ทันที</em> (bump page version + revision snapshot + FTS reindex). AI ใช้ MCP tool <code>toggle_task</code> ก็ได้ผลเดียวกัน (เช่น "tick task 3")</li>
        <li><strong>สีใน cell ของตาราง</strong> — ขึ้นต้น cell ด้วย <code>{`{bg=green}`}</code> เพื่อระบายพื้นหลัง และ/หรือ <code>{`{fg=red}`}</code> สำหรับสีตัวอักษร เช่น <code>{`| {bg=amber fg=red} ต้องแก้ |`}</code>. สีที่ใช้ได้: <code>red</code> <code>green</code> <code>amber</code> <code>blue</code> <code>cyan</code> <code>purple</code> <code>gray</code> — เป็นสีของ theme จึงอ่านออกทั้งโหมดสว่างและโหมดมืด. <code>color=</code> ใช้แทน <code>fg=</code> ได้ และใช้กับ header ได้ด้วย. marker มีผลเฉพาะต้น cell และต้องเป็น key กับชื่อสีที่รู้จัก ข้อความอื่นในวงเล็บปีกกา เช่น <code>{`{id}`}</code> จึงแสดงตามเดิม</li>
        <li><strong>ขึ้นบรรทัดใหม่ใน cell ของตาราง</strong> — cell ต้องอยู่บรรทัดเดียวใน source จึงใส่ <code>{`<br>`}</code> ตรงที่ต้องการตัดบรรทัด เช่น <code>{`| เชียงใหม่<br>เชียงราย |`}</code>. ใช้ <code>{`<br/>`}</code> <code>{`<br />`}</code> <code>{`</br>`}</code> หรือ <code>{`&#10;`}</code> ก็ได้. มีผลเฉพาะใน cell ของตาราง — ใน <code>code</code> และนอกตาราง <code>{`<br>`}</code> แสดงตามที่พิมพ์</li>
        <li><strong>Image ใน HTML embed</strong> — หรือใช้ <code>&lt;img src="/img/..." /&gt;</code> (หรือ URL ภายนอก) ใน <code>html-embed</code> เมื่อต้องการภาพคู่กับ text ใน layout เอง. URL ภายนอกก็ได้ แต่เฉพาะ <code>/img/</code> ภายในที่ <code>get_image</code> ดูได้ + กู้คืนได้</li>
        <li><strong>Block id <code>@N</code> + caption</strong> — rich block ทุกชนิด + ตาราง markdown ได้ <code>@N</code> ระดับ global. annotation มี caption ได้: <code>{`{@123 "คำบรรยายภาพ"}`}</code> — render เป็นข้อความ italic เล็กใต้ block (เหมือน HTML <code>&lt;figcaption&gt;</code>). AI ถาม "what is @123?" ผ่าน <code>get_block({"{ id, summary: true }"})</code> ได้ราคาถูก ๆ — ไม่ต้องดึง body</li>
        <li><strong>Tables, code blocks</strong> — markdown ปกติ + syntax highlight (Shiki)</li>
        <li><strong>Heading anchor</strong> — hover ที่ heading จะมี <code>#</code> สำหรับ copy URL ของหัวข้อ</li>
      </ul>

      <h3>การสร้างเนื้อหา</h3>
      <p>
        Portal นี้ <strong>รับเนื้อหาผ่าน MCP</strong> — ไม่มีปุ่ม "Create new" ในหน้า UI
        เพราะการสร้างจะทำผ่าน MCP client (เช่น Claude Code, Claude Desktop) ดูรายละเอียดที่ tab{" "}
        <em>MCP</em>
      </p>

      <h3>สิทธิ์ระดับโปรเจกต์</h3>
      <p>
        Admin สามารถกำหนดสิทธิ์ <code>view</code> หรือ <code>edit</code> ให้ user รายคนต่อ
        โปรเจกต์ผ่านเมนู <strong>Manage users</strong> → เลือก user → แท็บ <strong>Project access</strong>
        (กรองชื่อโปรเจกต์ได้ ตั้ง None / View / Edit ทีละโปรเจกต์ แล้วกด Save access). User ที่ไม่ได้รับ
        สิทธิ์จะมองไม่เห็นเนื้อหาของโปรเจกต์นั้นเลย — sidebar, search, และ MCP API กรองให้อัตโนมัติ.
        Admin มีสิทธิ์เต็มทุกโปรเจกต์โดยอัตโนมัติ.
      </p>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
// MCP GUIDE — English
// ═══════════════════════════════════════════════════════════════
function McpGuideEn() {
  return (
    <div className="help-content">
      <h2>MCP — For MCP Clients</h2>
      <p>
        WikiKai exposes an <strong>MCP Streamable HTTP endpoint</strong> at <code>/mcp</code>. An
        MCP client (e.g. Claude Code) connects and calls tools to create, read, or edit knowledge.
      </p>

      <h3>Register the MCP server</h3>
      <p>Add to <code>~/.claude/settings.json</code>:</p>
      <pre><code>{`{
  "mcpServers": {
    "wikikai": {
      "type": "http",
      "url": "http://<your-lan-ip>:3939/mcp"
    }
  }
}`}</code></pre>
      <p>Restart Claude Code — the client will see all the tools below.</p>

      <h3>Tools — Knowledge (whole documents)</h3>
      <table>
        <thead><tr><th>Tool</th><th>Purpose</th></tr></thead>
        <tbody>
          <tr><td><code>add_knowledge</code></td><td>Create a new document. Accepts title + project + tags + session_id + user_prompt + tokens_used + optional first_page. Returns <code>{`{ id, url }`}</code></td></tr>
          <tr><td><code>edit_knowledge</code></td><td>Update metadata (title / project / tags / session_id / user_prompt / tokens_used) — content is unchanged</td></tr>
          <tr><td><code>list_knowledge</code></td><td>List metadata only (filterable by project / tag / session_id / search) — content is not returned, saving tokens</td></tr>
          <tr><td><code>get_knowledge</code></td><td>Return metadata + page list (title, position, summary, line count, <code>version</code>) — no content</td></tr>
          <tr><td><code>delete_knowledge</code></td><td>Permanently delete a document with all its pages, revisions and prompt log — no undo</td></tr>
          <tr><td><code>get_outline</code></td><td>Return the tree of page titles + heading hierarchy <strong>without body</strong> — cheapest way to scan a doc, then <code>read_page</code> only what you need</td></tr>
        </tbody>
      </table>

      <h3>Tools — Pages (chapters / tabs)</h3>
      <table>
        <thead><tr><th>Tool</th><th>Purpose</th></tr></thead>
        <tbody>
          <tr><td><code>add_page</code></td><td>Add a page to a knowledge — accepts title + content + summary + keywords + position</td></tr>
          <tr><td><code>edit_page</code></td><td>Update content / title / summary / keywords (replace mode)</td></tr>
          <tr><td><code>delete_page</code></td><td>Permanently delete one page and its revisions; remaining pages move up</td></tr>
          <tr><td><code>reorder_pages</code></td><td>Change tab order — pass an array of page_ids as the new order (must be a permutation of all existing pages)</td></tr>
          <tr><td><code>move_page</code></td><td>Move one page. Within its knowledge pass one of <code>before</code> / <code>after</code> (a sibling page id) or <code>position</code> (1-based). To a <strong>different</strong> knowledge pass <code>knowledge_id</code> (+ optional <code>position</code>, default last) — the page keeps its id, history + images. (Humans: drag a page's handle onto another topic in the sidebar.)</td></tr>
        </tbody>
      </table>

      <h3>Tools — Fine-grained editing</h3>
      <table>
        <thead><tr><th>Tool</th><th>Purpose</th></tr></thead>
        <tbody>
          <tr><td><code>read_page</code></td><td>Read a page or just a line range — returns content + total_lines + <strong>parent knowledge structure</strong> (title + sibling pages with <code>is_current</code>) so you don't need a separate <code>get_knowledge</code> call. <strong>Two modes</strong>: <code>summary</code> (default for a whole page) collapses every block + table to a one-line <code>[@N kind 25 lines: caption]</code> placeholder + adds a <code>blocks</code> index — 5–10× token saving. <code>full</code> (default when you pass a line range) returns the markdown with <code>hash</code> for <code>edit_lines</code>. Every read returns the page <code>version</code> for <code>expected_version</code>. <strong>html-embed inline <code>style="..."</code> is stripped by default</strong> (saves 50–70%/block) and then <code>hash</code> is omitted — pass <code>include_styles: true</code> before editing such a page</td></tr>
          <tr><td><code>edit_lines</code></td><td>Replace lines [start..end] with new_text (<code>""</code> deletes them). ⚠️ Line numbers shift after every edit — pass <code>expected_hash</code> (the <code>hash</code> of a read of exactly that range) to gate against stale edits</td></tr>
          <tr><td><code>add_lines</code></td><td>Append text to the <strong>end</strong> of a page without computing a line range — a separating newline is added automatically. Optional <code>expected_hash</code> of the page's last line gates against drift</td></tr>
          <tr><td><code>insert_lines</code></td><td>Insert <code>new_text</code> <strong>before</strong> 1-based line <code>at</code>; existing lines shift down. Optional <code>expected_hash</code> of the line at <code>at</code> gates against drift. To replace lines use <code>edit_lines</code>; for pure append use <code>add_lines</code></td></tr>
          <tr><td><code>edit_section</code></td><td><strong>Recommended</strong> — replace the body under an exact heading line (e.g. <code>"## 3. Performance"</code>) up to the next equal-or-higher heading. More stable than line-based edits</td></tr>
          <tr><td><code>replace_text</code></td><td>Literal find/replace across one page or every page of a knowledge</td></tr>
        </tbody>
      </table>

      <h3>Tools — Search + helper</h3>
      <table>
        <thead><tr><th>Tool</th><th>Purpose</th></tr></thead>
        <tbody>
          <tr><td><code>search</code></td><td>Ranked search across content / title / keywords — terms weighted by rarity, so a natural-language question beats a keyword. Returns <code>{`{ kid, pid, line, heading, snippet, matched_terms, match_ratio, url }`}</code> per hit plus <code>total</code> relevant pages. The snippet + heading usually answer without a <code>read_page</code>; a low <code>match_ratio</code> marks a hit worth skipping. Matching is literal (no translation between Thai and English); <code>&amp;N</code> / <code>#N</code> / <code>@N</code> jump straight to that document / page / block Matching board tasks and project notes come back in <code>tasks</code> and <code>notes</code>, and <code>T12</code> / <code>N12</code> find that one.</td></tr>
          <tr><td><code>get_block</code></td><td>Fetch a rich block by its <code>@N</code> id in one call. Returns <code>{`{ kind, caption, source, inner, line_start, line_end, page_id, version, page_title, knowledge_id, url }`}</code>. Works for fenced blocks <em>and</em> markdown tables. <code>summary: true</code> → skip body; for tables you get <code>columns</code> + <code>row_count</code> + caption instead — cheap probe of large tables. <code>include_styles: true</code> → keep inline <code>style</code> attrs (html-embed kind only; default strips them, saves 50–70%)</td></tr>
          <tr><td><code>set_block_caption</code></td><td>Set / update / clear the caption on a block's annotation (rewrites <code>{`{@N "caption"}`}</code> in source). Args: <code>{`{ id, caption }`}</code> — pass <code>null</code> or empty string to remove. Caption is the same idea as an HTML <code>&lt;figcaption&gt;</code> — short text describing what the block IS, so future <code>get_block({"{ summary: true }"})</code> probes answer "what is @47?" cheaply</td></tr>
          <tr><td><code>find_table_rows</code></td><td>Search inside a table without pulling the whole body. Args: <code>{`{ block_id, q?, where?, columns?, limit? }`}</code> — <code>q</code> = substring (case-insensitive), <code>where</code> = exact column=value (AND across keys), <code>columns</code> = restrict <code>q</code> to these columns, <code>limit</code> default 50 / max 500. Returns <code>{`{ matches: [{row_index, columns, source_line, url}], total_matched, truncated }`}</code></td></tr>
          <tr><td><code>get_table_rows</code></td><td>Get rows as <code>{`{ columnName: cellText }`}</code> objects — <code>start</code> alone for one row, or plus <code>end</code> (inclusive) / <code>offset</code> (count) for a range; 0-based, negative wraps from the end (<code>-1</code> = last). Range is clamped and trimmed by <code>limit</code> (default 100 / max 500). Sliding-window reads over large tables instead of pulling the whole body</td></tr>
          <tr><td><code>get_table_rows_with_checkbox</code></td><td>Return only rows containing a <code>[ ]</code>/<code>[x]</code> checkbox. <code>checked: true</code> → fully-completed rows only, <code>false</code> → untouched rows only, omit → any row with a checkbox. Each match carries <code>checkboxes[].task_index</code>, ready to feed straight into <code>toggle_task</code></td></tr>
          <tr><td><code>append_table_rows</code></td><td>Append raw <code>| a | b |</code> rows after the last data row — the trailing <code>{`{@N}`}</code> annotation stays put. <code>expected_version</code> gates stale writes; returns the new row indices</td></tr>
          <tr><td><code>insert_table_rows</code></td><td>Insert rows <strong>before</strong> 0-based row <code>at</code> — <code>at: 0</code> prepends, <code>at = row_count</code> appends. Rows are validated up-front, no half-writes</td></tr>
          <tr><td><code>update_table_rows</code></td><td>Replace a contiguous row range with <code>new_rows</code> — the table may shrink or grow, and <code>[]</code> deletes the range. Header, separator + trailing <code>{`{@N}`}</code> line are preserved; <code>expected_version</code> recommended</td></tr>
          <tr><td><code>get_example</code></td><td>Markdown reference. <strong>3 read modes</strong> to keep tokens low: <code>outline_only:true</code> (heading list only) · <code>line_start/line_end</code> (slice) · default (full). <code>kind</code> = full / minimal / mermaid / chart / stats / steps / er / html / images / tasks</td></tr>
          <tr><td><code>get_prompt_log</code></td><td>Read the prompt log for a knowledge. Editing tools accept an opt-in <code>user_prompt</code>; only calls that pass it are logged (truncated to 500 chars, tied to the resulting page + version). Returns <code>{`{ page_id?, page_version?, tool_name, prompt, created_at }`}</code> entries newest-first plus the full <code>total</code> — use to answer "why did revision N happen?"</td></tr>
          <tr><td><code>get_upload_url</code></td><td>The way to upload a local image or file. Returns <code>{`{ image_url, file_url, expires_at, image_curl, file_curl }`}</code>; send each file with <code>curl --data-binary @file</code> to <code>image_url?alt=…</code> or <code>file_url?name=…&amp;description=…</code>. One link takes any number of uploads for 15 minutes. The response is the same as <code>add_image</code> / <code>add_file</code>. With <code>project</code> and an optional <code>folder</code>, as in <code>payment/slips</code>, the upload is kept in that project's Files even if no page shows it. No base64 upload exists over MCP</td></tr>
          <tr><td><code>add_file</code></td><td>Register a downloadable file that is already on the server machine — <code>{`{ path }`}</code> (same import roots as add_image) plus optional <code>name</code>, <code>description</code>. Returns <code>{`{ src, name, size_bytes, mime, url, fence }`}</code>; paste <code>fence</code> into a page as a <code>```file</code> block. For a file elsewhere use <code>get_upload_url</code>. Takes <code>project</code> and <code>folder</code> too. A file given no project is deleted after 7 days unless a page or task uses it</td></tr>
          <tr><td><code>seal_secret</code></td><td>Encrypt a credential — <code>{`{ text, label?, hint?, key? }`}</code> → <code>{`{ fence, label, key_source }`}</code>. Paste <code>fence</code> into a page as a <code>```secret</code> block. Omit <code>key</code> to use the server's <code>WIKIKAI_SECRET_KEY</code>; ask the user for one otherwise, never invent it. <code>label</code>/<code>hint</code> stay readable on the button — describe the secret, don't leak it</td></tr>
          <tr><td><code>reveal_secret</code></td><td>Decrypt one block — <code>{`{ block_id }`}</code> (the <code>@N</code>) or <code>{`{ page_id, label? | index? }`}</code>, plus <code>key?</code> (falls back to the server key). Returns <code>{`{ text, label, hint, block_id, page_id, index, key_source, url }`}</code>. Wrong key → error; several matching secrets → error listing them. Honours project view permission; every reveal is logged (never the text)</td></tr>
          <tr><td><code>toggle_task</code></td><td>Flip a checkbox on a page. Args: <code>{`{ page_id, index, expected_version? }`}</code> — <code>index</code> is the 0-based position among every box on the page in source order: <code>- [ ]</code> / <code>1. [ ]</code> list items, <code>[ ]</code> in table cells and <code>&lt;input type=checkbox&gt;</code> in html-embed (boxes in other code fences don't count). Same write-back path the rendered UI uses</td></tr>
        </tbody>
      </table>

      <h3>Tools — Projects, tasks, notes and files</h3>
      <table>
        <thead><tr><th>Tool</th><th>Purpose</th></tr></thead>
        <tbody>
          <tr><td><code>list_projects</code></td><td>Every project you can see, with its icon (<code>null</code>: none chosen) and document count. No arguments.</td></tr>
          <tr><td><code>edit_project</code></td><td>Set the icon beside a project's name. Args: <code>{`{ project, icon }`}</code>, where <code>icon</code> is a <a href="https://lucide.dev/icons/" target="_blank" rel="noopener noreferrer">Lucide</a> name such as <code>credit-card</code>, or <code>null</code> to remove it. An unknown name fails with close ones listed.</td></tr>
          <tr><td><code>add_task</code></td><td>Create a task on a project's board. Args: <code>{`{ project, title, description?, status?, assignee?, start_date?, due_date?, labels?, links?, session_id?, position?, module?, column?, milestone? }`}</code>.</td></tr>
          <tr><td><code>list_tasks</code></td><td>Compact rows in board order; defaults to todo, doing and review. Pass <code>next: true</code> for the next task to claim. Also returns the <code>instructions</code> of the boards listed.</td></tr>
          <tr><td><code>edit_board_instructions</code></td><td>Write the instructions above a board, when you ask for it. Args: <code>{`{ project, module?, text, expected_version? }`}</code>; with no <code>module</code> it writes General's, which apply to every board.</td></tr>
          <tr><td><code>get_task</code></td><td>One task in full, with description, links and its latest 20 <code>comments</code> (<code>all_comments: true</code> for every one), and the <code>instructions</code> of its board.</td></tr>
          <tr><td><code>add_task_comment</code></td><td>Add a comment to a task: progress, a finding, a question. Args: <code>{`{ task_id, body }`}</code>. No version needed. Agents cannot edit or delete comments.</td></tr>
          <tr><td><code>edit_task</code></td><td>Change any field, move status, add or remove links, archive. <code>expected_version</code> is required, so two sessions cannot claim one task.</td></tr>
          <tr><td><code>add_note</code></td><td>Create a note on a project: text, or a checklist with <code>items</code>. Args: <code>{`{ project, title?, body?, items?, labels?, pinned? }`}</code>.</td></tr>
          <tr><td><code>list_notes</code></td><td>Search or list notes as compact rows with a preview. Args: <code>{`{ project?, query?, state?, limit? }`}</code>. With no <code>project</code> it covers every project you can see. Use it for archived or trashed notes; <code>search</code> finds the rest.</td></tr>
          <tr><td><code>get_note</code></td><td>One note in full. Args: <code>{`{ note_id }`}</code>.</td></tr>
          <tr><td><code>edit_note</code></td><td>Change the text, list items or labels (needs <code>expected_version</code>), or pin, archive and trash. It cannot delete for good or change the colour.</td></tr>
          <tr><td><code>list_files</code></td><td>A project's files with path, size, type, <code>src</code> and the pages and tasks that use each one, plus <code>total</code> and <code>total_bytes</code>, and its apps. Args: <code>{`{ project, folder?, type?, query?, unused?, limit? }`}</code>.</td></tr>
          <tr><td><code>edit_file</code></td><td>Rename a file or move it to another folder, which is made if missing. Links in pages keep working. Args: <code>{`{ id, name?, folder? }`}</code>. Agents cannot delete files.</td></tr>
          <tr><td><code>add_app</code></td><td>Create an app from its text files; <code>index.html</code> is what opens. Returns the link, a ready <code>fence</code>, and <code>problems</code> such as a syntax error or a missing file. Args: <code>{`{ project, name, files: [{ path, content }], description?, folder? }`}</code>.</td></tr>
          <tr><td><code>read_app</code></td><td>An app's details, file list and versions, or one file with <code>path</code>. Args: <code>{`{ id, path?, line_start?, line_end?, version? }`}</code>.</td></tr>
          <tr><td><code>edit_app</code></td><td>Change part of an app without sending the rest: replace exact text, write or remove files, go back to an earlier version, rename or move it. Args: <code>{`{ id, replace?, write?, remove?, restore?, note?, name?, description?, folder? }`}</code>. Agents cannot delete apps.</td></tr>
        </tbody>
      </table>
      <p>A board task is not a page checkbox: <code>toggle_task</code> flips a <code>- [ ]</code> inside a page.</p>

      <h3>Block ids (<code>@N</code>) + captions</h3>
      <p>
        Every rendered rich block (mermaid / chart / chart-grid / stats / steps / html-embed) is stamped with a globally-unique id. The source carries it as <code>```mermaid {`{@123}`}</code>; the UI shows a small <code>@123</code> pill in the block's top-left corner on hover (click for a menu: copy or jump-to-edit). Users can then say "update @47" and you can <code>get_block({"{ id: 47 }"})</code> directly without searching.
      </p>
      <p>
        <strong>Caption a new block</strong> by writing <code>{`{@0 "caption"}`}</code> where the id would go — <code>```mermaid {`{@0 "Login flow"}`}</code>, or a <code>{`{@0 "…"}`}</code> line under a table. The server gives it a real id on save and keeps the caption; it also re-stamps an id that is already taken, e.g. by a block copied from another page.
      </p>
      <p>
        <strong>Captions</strong> — annotation can carry a quoted caption: <code>```mermaid {`{@123 "Architecture: API → DB"}`}</code>. Renders as small italic text directly below the block (semantically the same as an HTML <code>&lt;figcaption&gt;</code> / a Word figure caption). AI can probe "what is @123?" cheaply via <code>get_block({"{ id, summary: true }"})</code> — returns the caption without the body. Set/update/clear via <code>set_block_caption({"{ id, caption }"})</code>.
      </p>
      <p>
        <strong>Read whole pages efficiently</strong> — <code>read_page({"{ page_id, mode: \"summary\" }"})</code> returns a skeleton where every annotated block + table collapses to a one-line <code>[@N kind: caption]</code> placeholder. AI sees the page's structure + every block's caption in 5–10× fewer tokens than a full read, then picks which <code>@N</code> to fetch in full via <code>get_block</code>.
      </p>
      <p>
        <strong>Plain markdown tables</strong> also get an id — author it as a trailing <code>{`{@N}`}</code> line under the table (with one blank line in between):
      </p>
      <pre style={{ fontSize: 12, lineHeight: 1.4 }}>{`| col a | col b |
|-------|-------|
| 1     | 2     |

{@123}`}</pre>
      <p style={{ color: "var(--text-2)", fontSize: 12 }}>
        The renderer attaches it as <code>data-block-id</code> on the <code>&lt;table&gt;</code> so search-flash works. <code>injectBlockIds</code> auto-inserts the annotation on save when missing. Three read tools, pick the cheapest:
      </p>
      <ul>
        <li><code>get_block({"{ id, summary: true }"})</code> — probe schema only (<code>columns</code> + <code>row_count</code>), no body</li>
        <li><code>get_table_rows({"{ block_id, start, end? }"})</code> — one row or a range by index (<code>-1</code> = last)</li>
        <li><code>find_table_rows({"{ block_id, q?, where?, columns?, limit? }"})</code> — search inside the table (substring or exact column match) without pulling the whole body</li>
        <li><code>get_block({"{ id }"})</code> — full source/inner. Use sparingly for tables &gt; ~100 rows</li>
      </ul>

      <h4>Converting a block to a different type — keep the <code>@N</code></h4>
      <p>
        When AI converts <code>@123</code> from a markdown table to an <code>html-embed</code> (or stats → mermaid, etc.), the id should stay so existing <code>@123</code> references keep working. Best practice: include the annotation in the new source — fence: <code>{"```html-embed {@123}"}</code>; table: trailing <code>{"{@123}"}</code> line. <strong>If the new source omits it</strong>, <code>edit_lines</code> and <code>edit_section</code> auto-preserve every <code>{"{@N}"}</code> from the replaced region by injecting it into the first eligible slot in the new content (fence info / table-trailing line), in source order. Single-block conversions always keep the id; N:1 merges keep the first id, lose the rest.
      </p>

      <h3>Important fields</h3>
      <ul>
        <li><strong>session_id</strong> — Claude Code chat session UUID (works with <code>claude --resume &lt;id&gt;</code>). Available from a <code>UserPromptSubmit</code> hook's stdin JSON</li>
        <li><strong>user_prompt</strong> — the user's verbatim message that triggered the change. Accepted by the editing tools (add_page / edit_page / edit_lines / edit_section / insert_lines / add_lines / replace_text / move_page / the table tools / set_block_caption / toggle_task). When provided, the server appends a row to the <strong>prompt log</strong> linked to the knowledge + (optionally) page. Capped at 500 chars on insert. Read back with <code>get_prompt_log</code>; the info popover shows the same timeline.</li>
        <li><strong>tokens_used</strong> — optional, total tokens the client consumed (input + output) — surfaced in the info popover for cost tracking</li>
        <li><strong>project</strong> — group key (e.g. repo name) used to group entries in the sidebar</li>
        <li><strong>tags</strong> (knowledge) vs <strong>keywords</strong> (page) — tags classify knowledge entries and can be edited from the portal's <Kbd>i</Kbd> popover; keywords give a page extra words to be found by, which is how you make it findable under a term its body never uses (a synonym, an abbreviation, the other language)</li>
      </ul>

      <h3>Block-choice guidance — pick a prepared block FIRST</h3>
      <p>
        WikiKai gives you 7 prepared semantic blocks + plain markdown. Reach for <code>html-embed</code> only when no prepared block fits AND a custom HTML layout meaningfully improves understanding (gradient status cards, color-coded decision matrix, badges + flex layout, <code>&lt;details&gt;</code> accordions, inline SVG, iframes). Prepared blocks are cheaper to read (no inline-style noise), get richer tooling (<code>find_table_rows</code>, <code>get_table_rows</code>, chart re-themes), and render consistently across light/dark themes.
      </p>
      <table>
        <thead><tr><th>You want to show…</th><th>Use</th></tr></thead>
        <tbody>
          <tr><td>Flow, sequence, ER, gantt, state, mindmap</td><td><code>```mermaid</code></td></tr>
          <tr><td>Numeric series / comparison / trend</td><td><code>```chart</code> · <code>```chart-grid</code></td></tr>
          <tr><td>KPI numbers, dashboard headline figures</td><td><code>```stats</code></td></tr>
          <tr><td>Ordered procedure / how-to / runbook</td><td><code>```steps</code></td></tr>
          <tr><td>Tabular data</td><td><strong>plain markdown table</strong> — gets <code>@N</code>, <code>[ ]</code> in cells, <code>find_table_rows</code> search</td></tr>
          <tr><td>4+ side-by-side screenshots as gallery</td><td><code>```images</code></td></tr>
          <tr><td>Downloadable attachment (PDF / CSV / XLSX / ZIP …)</td><td><code>```file</code> — via <code>add_file</code>, shows name · size · type · View · Download</td></tr>
          <tr><td>Password / token / key that belongs with the doc</td><td><code>```secret</code> — via <code>seal_secret</code>, 🔒 button, decrypts in the browser with the reader's key</td></tr>
          <tr><td>Single image inline / in prose / table cell</td><td>plain markdown <code>{`![alt](src "WxH")`}</code> — drag-resize + click-lightbox built in</td></tr>
          <tr><td>Custom layout with row/col colors, gradient cards, badges, custom <code>&lt;details&gt;</code>, inline SVG, iframe</td><td><code>```html-embed</code> (last resort)</td></tr>
        </tbody>
      </table>

      <h3>Token-efficient reads (defaults that just work)</h3>
      <p>
        Three savings, all opt-out (default behavior is the cheap path):
      </p>
      <ul>
        <li><strong><code>read_page({"{ page_id }"})</code> — summary by default</strong>. Every annotated rich block + table collapses to one <code>[@N kind 25 lines: caption]</code> line (or <code>[@N table 12r × 3c: caption]</code>). AI sees the page's outline + every block's caption + line count without paying for diagram source / chart JSON / table rows. <strong>`hash` is omitted</strong> — pass <code>mode: "full"</code> when you're going to edit.</li>
        <li><strong><code>get_block({"{ summary: true }"})</code></strong> — returns caption + kind + line range only (no source/inner). For tables also returns <code>columns</code> + <code>row_count</code>. Use to answer "what is @47?" without fetching the body.</li>
        <li><strong>Inline <code>style="..."</code> stripping</strong> — applied by default to every <code>html-embed</code> body returned from <code>get_block</code> or <code>read_page</code>. Saves 50–70% per block. Pass <code>include_styles: true</code> when working on presentation. <code>hash</code> is omitted when stripping occurred — re-read with <code>include_styles: true</code> to get a hash for <code>edit_lines</code>.</li>
      </ul>
      <p style={{ color: "var(--text-2)", fontSize: 12 }}>
        Pair these with <strong>captions</strong>: write <code>{`{@123 "Short description"}`}</code> on every non-trivial block so all three savings above stay useful (a captionless block in summary mode just shows <code>[@123 mermaid]</code> which doesn't help AI decide whether to fetch).
      </p>

      <h3>Recommended workflow</h3>
      <ol>
        <li>
          <strong>Scan an example cheaply:</strong> <code>get_example({"{ kind: 'full', outline_only: true }"})</code> →
          you get the heading list + total_lines without the body (~10× cheaper)
        </li>
        <li>
          <strong>Read only the section you need:</strong> looking at the outline, pick a heading at line N → call{" "}
          <code>get_example({"{ kind: 'full', line_start: N, line_end: N+20 }"})</code>
        </li>
        <li><strong>Create:</strong> <code>add_knowledge</code> with a <code>first_page</code> — include session_id + user_prompt</li>
        <li><strong>Add pages:</strong> use <code>add_page</code> per chapter — one page per major heading works well</li>
        <li><strong>Come back later:</strong> <code>get_outline</code> to scan → <code>read_page</code> the part of interest → <code>edit_section</code> to change the body. Or if the user refers to a block by id ("update @47"): <code>get_block({"{ id: 47 }"})</code> → <code>read_page</code> for a fresh hash → <code>edit_lines</code></li>
        <li><strong>Recall:</strong> use <code>search</code> to find the right spot and continue from there</li>
      </ol>
      <p>
        🎓 The <code>📘 คู่มือใช้งาน WikiKai — Tutorial</code> knowledge document (URL <code>/&amp;4</code>)
        is a live, rendered example covering every fence type — also browsable via <code>get_outline({"{ knowledge_id: 4 }"})</code>
        + <code>read_page({"{ page_id: N, line_start, line_end }"})</code>.
      </p>

      <h3>Example call (TypeScript SDK)</h3>
      <pre><code>{`import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from
  "@modelcontextprotocol/sdk/client/streamableHttp.js";

const c = new Client({ name: "demo", version: "0" });
await c.connect(new StreamableHTTPClientTransport(
  new URL("http://<your-lan-ip>:3939/mcp")
));

await c.callTool({
  name: "add_knowledge",
  arguments: {
    title: "My architecture notes",
    project: "myrepo",
    session_id: "550e8400-...",
    user_prompt: "Explain the architecture",
    tokens_used: 1240,
    first_page: {
      title: "Overview",
      content: "# Hi\\n\\n\\\`\\\`\\\`mermaid\\nflowchart LR\\n  A-->B\\n\\\`\\\`\\\`"
    }
  }
});`}</code></pre>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
// MCP GUIDE — Thai
// ═══════════════════════════════════════════════════════════════
function McpGuideTh() {
  return (
    <div className="help-content">
      <h2>MCP — สำหรับ MCP Client</h2>
      <p>
        WikiKai expose <strong>MCP Streamable HTTP endpoint</strong> ที่ <code>/mcp</code> — MCP client
        (เช่น Claude Code) เชื่อมต่อแล้วเรียก tool เพื่อสร้าง / อ่าน / แก้ไข knowledge ได้
      </p>

      <h3>ลงทะเบียน MCP server</h3>
      <p>เพิ่มใน <code>~/.claude/settings.json</code>:</p>
      <pre><code>{`{
  "mcpServers": {
    "wikikai": {
      "type": "http",
      "url": "http://<your-lan-ip>:3939/mcp"
    }
  }
}`}</code></pre>
      <p>Restart Claude Code → client จะเห็น tool ทั้งหมดของ WikiKai</p>

      <h3>Tools — Knowledge (เอกสารทั้งเล่ม)</h3>
      <table>
        <thead><tr><th>Tool</th><th>หน้าที่</th></tr></thead>
        <tbody>
          <tr><td><code>add_knowledge</code></td><td>สร้างเอกสารใหม่. รับ title + project + tags + session_id + user_prompt + tokens_used + first_page (optional). คืน <code>{`{ id, url }`}</code></td></tr>
          <tr><td><code>edit_knowledge</code></td><td>แก้ metadata (title/project/tags/session_id/user_prompt/tokens_used) — ไม่แตะ content</td></tr>
          <tr><td><code>list_knowledge</code></td><td>list metadata เท่านั้น (กรอง project/tag/session_id/search) — ไม่ส่ง content เพื่อประหยัด token</td></tr>
          <tr><td><code>get_knowledge</code></td><td>คืน metadata + page list (title, position, summary, line count, <code>version</code>) — ไม่มี content</td></tr>
          <tr><td><code>delete_knowledge</code></td><td>ลบเอกสารถาวรพร้อมทุก page, revision และ prompt log — ย้อนไม่ได้</td></tr>
          <tr><td><code>get_outline</code></td><td>คืน tree ของ page title + heading hierarchy <strong>ไม่มี body</strong> — สแกนได้เร็ว, ค่อย <code>read_page</code> เฉพาะส่วนสนใจ</td></tr>
        </tbody>
      </table>

      <h3>Tools — Pages (chapters/tabs)</h3>
      <table>
        <thead><tr><th>Tool</th><th>หน้าที่</th></tr></thead>
        <tbody>
          <tr><td><code>add_page</code></td><td>เพิ่ม page ใหม่ใน knowledge — รับ title + content + summary + keywords + position</td></tr>
          <tr><td><code>edit_page</code></td><td>แก้ content/title/summary/keywords (replace mode)</td></tr>
          <tr><td><code>delete_page</code></td><td>ลบ page เดียวถาวรพร้อม revision (page ถัดไปเลื่อนขึ้นเอง) — ย้อนไม่ได้</td></tr>
          <tr><td><code>reorder_pages</code></td><td>เปลี่ยนลำดับ tab — ส่ง array ของ page_id ใน order ใหม่ (permutation)</td></tr>
          <tr><td><code>move_page</code></td><td>ย้าย page เดียว. ภายใน knowledge เดิมส่งอย่างใดอย่างหนึ่ง: <code>before</code> / <code>after</code> (id ของ page ข้าง ๆ) หรือ <code>position</code> (1-based). ย้ายไป knowledge <strong>อื่น</strong> ส่ง <code>knowledge_id</code> (+ <code>position</code> ถ้าไม่อยากให้ไปท้ายสุด) — คง id, history + รูป. (คน: ลาก handle ของ page ไปวางบน topic อื่นใน sidebar)</td></tr>
        </tbody>
      </table>

      <h3>Tools — แก้ไขแบบละเอียด</h3>
      <table>
        <thead><tr><th>Tool</th><th>หน้าที่</th></tr></thead>
        <tbody>
          <tr><td><code>read_page</code></td><td>อ่าน page หรือเฉพาะ line range — คืน content + total_lines + <strong>โครงสร้าง knowledge ของ page นั้น</strong> (title + รายการ page พี่น้องพร้อม <code>is_current</code>) — ไม่ต้องเรียก <code>get_knowledge</code> เพิ่ม. <strong>2 modes</strong>: <code>summary</code> (default เมื่ออ่านทั้งหน้า) ยุบทุก block + ตารางเป็น <code>[@N kind 25 lines: caption]</code> + เพิ่ม <code>blocks</code> index — ประหยัด token 5–10 เท่า. <code>full</code> (default เมื่อระบุช่วงบรรทัด) คืน markdown พร้อม <code>hash</code> สำหรับ <code>edit_lines</code>. ทุกครั้งที่อ่านจะได้ <code>version</code> ของ page ไว้ใช้กับ <code>expected_version</code>. <strong>html-embed inline <code>style="..."</code> ถูกตัดเป็น default</strong> (ประหยัด 50–70%/block) และเมื่อถูกตัดจะไม่มี <code>hash</code> — ส่ง <code>include_styles: true</code> ก่อนแก้หน้าแบบนั้น</td></tr>
          <tr><td><code>edit_lines</code></td><td>แทนที่ line [start..end] ด้วย new_text (<code>""</code> = ลบทิ้ง). ⚠️ Line shift ทุกครั้งที่แก้ — ใส่ <code>expected_hash</code> (<code>hash</code> จากการอ่านช่วงนั้นพอดี) เพื่อ gate กัน stale edit</td></tr>
          <tr><td><code>add_lines</code></td><td>ต่อท้าย text ที่<strong>ท้าย page</strong> โดยไม่ต้องคำนวณ line range — server เติม newline คั่นให้อัตโนมัติ. <code>expected_hash</code> (optional) ของบรรทัดสุดท้ายไว้ gate กัน drift</td></tr>
          <tr><td><code>insert_lines</code></td><td>แทรก <code>new_text</code> <strong>ก่อน</strong>บรรทัด <code>at</code> (1-based); บรรทัดเดิมเลื่อนลง. <code>expected_hash</code> (optional) ของบรรทัดที่ <code>at</code> ไว้ gate กัน drift. จะแทนที่บรรทัดใช้ <code>edit_lines</code>, จะต่อท้ายอย่างเดียวใช้ <code>add_lines</code></td></tr>
          <tr><td><code>edit_section</code></td><td><strong>แนะนำ</strong> — แทน body ใต้ heading exact match (เช่น <code>"## 3. Performance"</code>) จนถึง heading ระดับเท่าหรือสูงกว่าถัดไป stable กว่า line-based</td></tr>
          <tr><td><code>replace_text</code></td><td>find/replace literal string ใน 1 page หรือทุก page ของ knowledge</td></tr>
        </tbody>
      </table>

      <h3>Tools — Search + Helper</h3>
      <table>
        <thead><tr><th>Tool</th><th>หน้าที่</th></tr></thead>
        <tbody>
          <tr><td><code>search</code></td><td>ค้นแบบจัดอันดับข้าม content/title/keywords — ถ่วงน้ำหนักคำตามความหายาก ถามเป็นประโยคจึงได้ผลดีกว่าคีย์เวิร์ด. คืน <code>{`{ kid, pid, line, heading, snippet, matched_terms, match_ratio, url }`}</code> ต่อ hit พร้อม <code>total</code> = จำนวนหน้าที่เกี่ยวข้อง. snippet + heading มักพอตอบได้โดยไม่ต้อง <code>read_page</code>; <code>match_ratio</code> ต่ำ = hit อ่อน ข้ามได้. จับคู่ตามตัวอักษร (ไม่แปลไทย↔อังกฤษ); <code>&amp;N</code> / <code>#N</code> / <code>@N</code> กระโดดไปที่เอกสาร / page / block นั้นเลย งานและโน้ตที่ตรงจะอยู่ใน <code>tasks</code> และ <code>notes</code> ส่วน <code>T12</code> / <code>N12</code> ใช้หารายการนั้นโดยตรง</td></tr>
          <tr><td><code>get_block</code></td><td>ดึง rich block ด้วย <code>@N</code> id ใน 1 call. คืน <code>{`{ kind, caption, source, inner, line_start, line_end, page_id, version, page_title, knowledge_id, url }`}</code>. ใช้ได้ทั้ง fenced block <em>และ</em> markdown table. <code>summary: true</code> → ข้าม body; สำหรับตารางได้ <code>columns</code> + <code>row_count</code> + caption — probe ตารางใหญ่แบบประหยัด token. <code>include_styles: true</code> → เก็บ inline <code>style</code> ไว้ (เฉพาะ html-embed; default ตัด ประหยัด 50–70%)</td></tr>
          <tr><td><code>set_block_caption</code></td><td>ตั้ง / อัปเดต / ล้าง caption ของ block (เขียน <code>{`{@N "caption"}`}</code> ใน source). Args: <code>{`{ id, caption }`}</code> — ส่ง <code>null</code> หรือ empty string เพื่อล้าง. Caption คือคำบรรยายภาพ (เหมือน HTML <code>&lt;figcaption&gt;</code>) — สั้น ๆ บอกว่า block นี้คืออะไร เพื่อ <code>get_block({"{ summary: true }"})</code> ในอนาคตตอบ "@47 คืออะไร" ได้ราคาถูก ๆ</td></tr>
          <tr><td><code>find_table_rows</code></td><td>ค้นในตารางโดยไม่ต้องดูดทั้ง body. Args: <code>{`{ block_id, q?, where?, columns?, limit? }`}</code> — <code>q</code> = substring (case-insensitive), <code>where</code> = exact column=value (AND), <code>columns</code> = จำกัด <code>q</code> ให้ค้นแค่บางคอลัมน์, <code>limit</code> default 50 / max 500. คืน <code>{`{ matches: [{row_index, columns, source_line, url}], total_matched, truncated }`}</code></td></tr>
          <tr><td><code>get_table_rows</code></td><td>ดึงแถวเป็น <code>{`{ columnName: cellText }`}</code> — <code>start</code> อย่างเดียว = 1 แถว, หรือเพิ่ม <code>end</code> (inclusive) / <code>offset</code> (จำนวน) เป็นช่วง; 0-based, เลขลบนับจากท้าย (<code>-1</code> = แถวสุดท้าย). ช่วงถูก clamp + ตัดด้วย <code>limit</code> (default 100 / max 500). ใช้อ่านตารางใหญ่แบบ sliding window แทนดูดทั้ง body</td></tr>
          <tr><td><code>get_table_rows_with_checkbox</code></td><td>คืนเฉพาะแถวที่มี checkbox <code>[ ]</code>/<code>[x]</code>. <code>checked: true</code> → เฉพาะแถวที่ติ๊กครบ, <code>false</code> → เฉพาะแถวที่ยังไม่ติ๊กเลย, ไม่ส่ง → แถวไหนก็ได้ที่มี checkbox. แต่ละ match มี <code>checkboxes[].task_index</code> ส่งเข้า <code>toggle_task</code> ได้ทันที</td></tr>
          <tr><td><code>append_table_rows</code></td><td>เพิ่มแถว <code>| a | b |</code> ต่อท้ายแถวข้อมูลสุดท้าย — บรรทัด annotation <code>{`{@N}`}</code> อยู่ที่เดิม. <code>expected_version</code> ไว้ gate stale write; คืน index ของแถวใหม่</td></tr>
          <tr><td><code>insert_table_rows</code></td><td>แทรกแถว<strong>ก่อน</strong>แถวที่ <code>at</code> (0-based) — <code>at: 0</code> = บนสุด, <code>at = row_count</code> = ต่อท้าย. validate ทุกแถวก่อนเขียน ไม่มี half-write</td></tr>
          <tr><td><code>update_table_rows</code></td><td>แทนที่ช่วงแถวด้วย <code>new_rows</code> — ตารางหดหรือขยายได้, <code>[]</code> = ลบช่วงนั้น. header, separator + บรรทัด <code>{`{@N}`}</code> ท้ายตารางคงเดิม; แนะนำส่ง <code>expected_version</code></td></tr>
          <tr><td><code>get_example</code></td><td>ดูตัวอย่าง markdown. <strong>3 โหมดอ่าน</strong> เพื่อประหยัด token: <code>outline_only:true</code> (เห็นแค่ heading) · <code>line_start/line_end</code> (slice) · default (full). <code>kind</code> = full / minimal / mermaid / chart / stats / steps / er / html / images / tasks</td></tr>
          <tr><td><code>get_prompt_log</code></td><td>อ่าน log ของ <code>user_prompt</code> ใน knowledge. tool แก้ไขรับ <code>user_prompt</code> เป็น opt-in — บันทึกเฉพาะ call ที่ส่งมา (ตัดที่ 500 ตัวอักษร ผูกกับ page + version ที่เกิด). คืน entry ใหม่สุดก่อน (page_id?, page_version?, tool_name, prompt, created_at) พร้อม <code>total</code> ทั้งหมด. ใช้ตอบ "ทำไม revision N ถึงเกิด"</td></tr>
          <tr><td><code>get_upload_url</code></td><td>วิธีอัปโหลดรูปหรือไฟล์จากเครื่อง. คืน <code>{`{ image_url, file_url, expires_at, image_curl, file_curl }`}</code>; ส่งไฟล์ด้วย <code>curl --data-binary @file</code> ไปที่ <code>image_url?alt=…</code> หรือ <code>file_url?name=…&amp;description=…</code>. ลิงก์เดียวอัปโหลดได้หลายไฟล์ภายใน 15 นาที. ผลลัพธ์เหมือน <code>add_image</code> / <code>add_file</code>. ถ้าระบุ <code>project</code> และ <code>folder</code> (ไม่บังคับ) เช่น <code>payment/slips</code> ไฟล์จะเก็บใน Files ของ project นั้นแม้ไม่มีหน้าไหนใช้. ไม่มีการอัปโหลดแบบ base64 ผ่าน MCP</td></tr>
          <tr><td><code>add_file</code></td><td>ลงทะเบียนไฟล์ที่อยู่บนเครื่อง server อยู่แล้ว — <code>{`{ path }`}</code> (root เดียวกับ add_image) + <code>name?</code>, <code>description?</code>. คืน <code>{`{ src, name, size_bytes, mime, url, fence }`}</code> — วาง <code>fence</code> ลงหน้าได้เลย เป็น <code>```file</code> block. ไฟล์จากที่อื่นใช้ <code>get_upload_url</code>. ระบุ <code>project</code> และ <code>folder</code> ได้เช่นกัน. ไฟล์ที่ไม่ระบุ project จะถูกลบหลัง 7 วัน ถ้าไม่มีหน้าหรืองานไหนใช้</td></tr>
          <tr><td><code>seal_secret</code></td><td>เข้ารหัส credential — <code>{`{ text, label?, hint?, key? }`}</code> → <code>{`{ fence, label, key_source }`}</code>. วาง <code>fence</code> ลงหน้าเป็น block <code>```secret</code>. ไม่ส่ง <code>key</code> = ใช้ <code>WIKIKAI_SECRET_KEY</code> ของ server; ถ้าไม่มีให้ถาม user ห้ามคิดเอง. <code>label</code>/<code>hint</code> อ่านได้บนปุ่ม — บอกว่าเป็นอะไร ไม่ใช่ค่าจริง</td></tr>
          <tr><td><code>reveal_secret</code></td><td>ถอดรหัส 1 block — <code>{`{ block_id }`}</code> (<code>@N</code>) หรือ <code>{`{ page_id, label? | index? }`}</code> + <code>key?</code> (ไม่ส่ง = ลอง key ของ server). คืน <code>{`{ text, label, hint, block_id, page_id, index, key_source, url }`}</code>. key ผิด → error; ตรงหลาย secret → error พร้อมรายชื่อ. เคารพสิทธิ์ view ของ project; ทุกครั้งที่ถอดจะลง activity log (ไม่บันทึกข้อความ)</td></tr>
          <tr><td><code>toggle_task</code></td><td>กลับสถานะ checkbox ในหน้า. Args: <code>{`{ page_id, index, expected_version? }`}</code> — <code>index</code> เป็นลำดับ 0-based ของทุก checkbox ในหน้าตามลำดับ source: รายการ <code>- [ ]</code> / <code>1. [ ]</code>, <code>[ ]</code> ในช่องตาราง และ <code>&lt;input type=checkbox&gt;</code> ใน html-embed (ใน code fence อื่นไม่นับ). เส้นทางเดียวกับ web UI ตอนคลิก checkbox</td></tr>
        </tbody>
      </table>

      <h3>Tools — project งาน และโน้ต</h3>
      <table>
        <thead><tr><th>Tool</th><th>หน้าที่</th></tr></thead>
        <tbody>
          <tr><td><code>list_projects</code></td><td>ทุก project ที่คุณเห็นได้ พร้อมไอคอน (<code>null</code> = ยังไม่ได้เลือก) และจำนวนเอกสาร ไม่ต้องส่ง argument</td></tr>
          <tr><td><code>edit_project</code></td><td>ใส่ไอคอนหน้าชื่อ project Args: <code>{`{ project, icon }`}</code> โดย <code>icon</code> เป็นชื่อไอคอนของ <a href="https://lucide.dev/icons/" target="_blank" rel="noopener noreferrer">Lucide</a> เช่น <code>credit-card</code> หรือ <code>null</code> เพื่อเอาออก ถ้าไม่มีชื่อนั้นจะแจ้งชื่อที่ใกล้เคียงกลับมา</td></tr>
          <tr><td><code>add_task</code></td><td>สร้างงานบนบอร์ดของ project Args: <code>{`{ project, title, description?, status?, assignee?, start_date?, due_date?, labels?, links?, session_id?, position?, module?, column?, milestone? }`}</code></td></tr>
          <tr><td><code>list_tasks</code></td><td>รายการย่อตามลำดับบนบอร์ด ค่าเริ่มต้นคือ todo, doing และ review ส่ง <code>next: true</code> เพื่อขอแค่งานถัดไปที่ควรหยิบ และคืน <code>instructions</code> ของบอร์ดที่แสดงมาด้วย</td></tr>
          <tr><td><code>edit_board_instructions</code></td><td>เขียนคำอธิบายเหนือบอร์ดเมื่อคุณสั่ง Args: <code>{`{ project, module?, text, expected_version? }`}</code> ถ้าไม่ระบุ <code>module</code> จะเขียนของ General ซึ่งมีผลกับทุกบอร์ด</td></tr>
          <tr><td><code>get_task</code></td><td>งานหนึ่งรายการแบบเต็ม พร้อม description ลิงก์ <code>comments</code> ล่าสุด 20 อัน (<code>all_comments: true</code> = ทั้งหมด) และ <code>instructions</code> ของบอร์ด</td></tr>
          <tr><td><code>add_task_comment</code></td><td>เพิ่ม comment ในงาน เช่น ความคืบหน้า สิ่งที่พบ หรือคำถาม Args: <code>{`{ task_id, body }`}</code> ไม่ต้องส่ง version และ agent แก้หรือลบ comment ไม่ได้</td></tr>
          <tr><td><code>edit_task</code></td><td>แก้ทุก field, ย้าย status, เพิ่มหรือลบลิงก์ และ archive ต้องส่ง <code>expected_version</code> เสมอ เพื่อไม่ให้สอง session หยิบงานเดียวกัน</td></tr>
          <tr><td><code>add_note</code></td><td>สร้างโน้ตใน project เป็นข้อความ หรือเป็นรายการด้วย <code>items</code> Args: <code>{`{ project, title?, body?, items?, labels?, pinned? }`}</code></td></tr>
          <tr><td><code>list_notes</code></td><td>ค้นหาหรือแสดงรายการโน้ตแบบย่อพร้อมตัวอย่างข้อความ Args: <code>{`{ project?, query?, state?, limit? }`}</code> ถ้าไม่ระบุ <code>project</code> จะค้นทุก project ที่คุณเห็น ใช้ tool นี้เมื่อต้องการโน้ตที่ archive หรืออยู่ในถังขยะ ส่วนที่เหลือ <code>search</code> หาให้</td></tr>
          <tr><td><code>get_note</code></td><td>อ่านโน้ตเดียวแบบเต็ม Args: <code>{`{ note_id }`}</code></td></tr>
          <tr><td><code>edit_note</code></td><td>แก้ข้อความ รายการ หรือ label (ต้องส่ง <code>expected_version</code>) รวมถึงปักหมุด archive และย้ายไปถังขยะ แต่ลบถาวรหรือเปลี่ยนสีไม่ได้</td></tr>
          <tr><td><code>list_files</code></td><td>รายการไฟล์ของ project พร้อม path ขนาด ชนิด <code>src</code> และหน้ากับงานที่ใช้ไฟล์นั้น รวมถึง <code>total</code> และ <code>total_bytes</code> พร้อมรายการ app Args: <code>{`{ project, folder?, type?, query?, unused?, limit? }`}</code></td></tr>
          <tr><td><code>edit_file</code></td><td>เปลี่ยนชื่อไฟล์หรือย้ายโฟลเดอร์ (สร้างให้ถ้ายังไม่มี) โดยลิงก์ในหน้าไม่เสีย Args: <code>{`{ id, name?, folder? }`}</code> AI ลบไฟล์ไม่ได้</td></tr>
          <tr><td><code>add_app</code></td><td>สร้าง app จากไฟล์ข้อความ โดยเปิดที่ <code>index.html</code> คืนลิงก์ <code>fence</code> ที่วางในหน้าได้เลย และ <code>problems</code> เช่น syntax ผิดหรือไฟล์ที่ขาด Args: <code>{`{ project, name, files: [{ path, content }], description?, folder? }`}</code></td></tr>
          <tr><td><code>read_app</code></td><td>รายละเอียด รายชื่อไฟล์ และเวอร์ชันของ app หรืออ่านไฟล์เดียวด้วย <code>path</code> Args: <code>{`{ id, path?, line_start?, line_end?, version? }`}</code></td></tr>
          <tr><td><code>edit_app</code></td><td>แก้บางส่วนของ app โดยไม่ต้องส่งใหม่ทั้งชุด: แทนข้อความ เขียนหรือลบไฟล์ กลับไปเวอร์ชันเก่า เปลี่ยนชื่อหรือย้าย Args: <code>{`{ id, replace?, write?, remove?, restore?, note?, name?, description?, folder? }`}</code> AI ลบ app ไม่ได้</td></tr>
        </tbody>
      </table>
      <p>งานบนบอร์ดไม่ใช่ checkbox ในหน้า: <code>toggle_task</code> ใช้สลับ <code>- [ ]</code> ภายในหน้าเท่านั้น</p>

      <h3>Block id (<code>@N</code>) + caption</h3>
      <p>
        ทุก rich block (mermaid / chart / chart-grid / stats / steps / html-embed) ที่ render จะได้เลข <code>@N</code> แบบ global. ใน source markdown ติดเป็น <code>```mermaid {`{@123}`}</code>; UI แสดง pill <code>@123</code> มุมซ้ายบนของ block ตอน hover (คลิกเปิดเมนู: copy หรือเข้า editor ที่ block นั้น). User บอก "อัพเดต @47" → <code>get_block({"{ id: 47 }"})</code> ได้เลย ไม่ต้องค้นเอง.
      </p>
      <p>
        <strong>ใส่ caption ให้ block ใหม่</strong> ด้วยการเขียน <code>{`{@0 "caption"}`}</code> ตรงที่ id จะอยู่ — <code>```mermaid {`{@0 "Login flow"}`}</code> หรือบรรทัด <code>{`{@0 "…"}`}</code> ใต้ตาราง. server จะให้ id จริงตอน save และเก็บ caption ไว้; id ที่ซ้ำกับ block อื่น (เช่น copy มาจากหน้าอื่น) ก็จะได้ id ใหม่เช่นกัน.
      </p>
      <p>
        <strong>Caption (คำบรรยายภาพ)</strong> — annotation มีคำบรรยายได้: <code>```mermaid {`{@123 "Architecture: API → DB"}`}</code>. แสดงเป็นข้อความ italic เล็กสีจางใต้ block (semantic เดียวกับ HTML <code>&lt;figcaption&gt;</code> หรือ caption ในเอกสารทั่วไป). AI ใช้ <code>get_block({"{ id, summary: true }"})</code> จะได้ caption โดยไม่ต้องดึง body — ตอบคำถาม "@123 คืออะไร" ราคาถูก ๆ. ตั้ง/อัปเดต/ล้างด้วย <code>set_block_caption({"{ id, caption }"})</code>.
      </p>
      <p>
        <strong>อ่านทั้งหน้าให้ประหยัด token</strong> — <code>read_page({"{ page_id, mode: \"summary\" }"})</code> คืน skeleton ที่ทุก block + ตารางที่มี <code>@N</code> ยุบเป็นบรรทัดเดียว <code>[@N kind: caption]</code>. AI เห็นโครงสร้างหน้า + caption ของทุก block ใช้ token น้อยกว่า full read 5–10 เท่า. แล้วเลือก fetch เฉพาะ <code>@N</code> ที่ต้องใช้ผ่าน <code>get_block</code>.
      </p>
      <p>
        <strong>ตาราง markdown</strong> ก็ได้ <code>@N</code> เหมือนกัน — เขียนเป็นบรรทัด <code>{`{@N}`}</code> ใต้ตาราง (เว้น 1 บรรทัดก่อน):
      </p>
      <pre style={{ fontSize: 12, lineHeight: 1.4 }}>{`| col a | col b |
|-------|-------|
| 1     | 2     |

{@123}`}</pre>
      <p style={{ color: "var(--text-2)", fontSize: 12 }}>
        renderer แปะเป็น <code>data-block-id</code> บน <code>&lt;table&gt;</code> ให้ — search-flash ใช้งานได้. <code>injectBlockIds</code> เติม annotation ให้อัตโนมัติตอน save. มี 3 ทางอ่าน เลือกที่ประหยัด token ที่สุด:
      </p>
      <ul>
        <li><code>get_block({"{ id, summary: true }"})</code> — probe เฉพาะ schema (<code>columns</code> + <code>row_count</code>) ไม่มี body</li>
        <li><code>get_table_rows({"{ block_id, start, end? }"})</code> — 1 แถวหรือช่วงแถวตาม index (<code>-1</code> = แถวสุดท้าย)</li>
        <li><code>find_table_rows({"{ block_id, q?, where?, columns?, limit? }"})</code> — ค้นในตาราง (substring หรือ exact column match) ไม่ดูดทั้ง body</li>
        <li><code>get_block({"{ id }"})</code> — source/inner เต็ม. ระวังตารางใหญ่ ๆ (&gt; ~100 แถว)</li>
      </ul>

      <h4>เปลี่ยนชนิด block — เก็บ <code>@N</code> เดิมไว้</h4>
      <p>
        เวลา AI แปลง <code>@123</code> จากตาราง markdown เป็น <code>html-embed</code> (หรือ stats → mermaid ฯลฯ) <strong>id ต้องคงเดิม</strong> เพื่อ reference เก่าใช้งานได้. วิธีที่ดีที่สุด: ใส่ annotation ใน source ใหม่ — fence: <code>{"```html-embed {@123}"}</code>; ตาราง: บรรทัด <code>{"{@123}"}</code> ใต้ตาราง. <strong>ถ้าลืม ไม่เป็นไร</strong> — <code>edit_lines</code> + <code>edit_section</code> auto-preserve ทุก <code>{"{@N}"}</code> ที่อยู่ใน region ที่กำลังถูกแทน, ฉีดใส่ slot แรกที่เหมาะใน content ใหม่ (fence info / บรรทัดท้ายตาราง) ตามลำดับ source. แปลง 1 block ก็คง id ได้เสมอ; N:1 merge เก็บ id ตัวแรก, ที่เหลือเสีย.
      </p>

      <h3>Fields สำคัญ</h3>
      <ul>
        <li><strong>session_id</strong> — Claude Code chat session UUID (ใช้กับ <code>claude --resume &lt;id&gt;</code> ได้). ดึงจาก hook input ของ <code>UserPromptSubmit</code> ก็ได้</li>
        <li><strong>user_prompt</strong> — ข้อความผู้ใช้ verbatim ที่กระตุ้นให้เกิดการแก้. tool แก้ไขรับ field นี้ (add_page / edit_page / edit_lines / edit_section / insert_lines / add_lines / replace_text / move_page / tool ตาราง / set_block_caption / toggle_task). เมื่อใส่มา server เก็บลง <strong>prompt log</strong> ผูกกับ knowledge + (ถ้ามี) page นั้น ๆ. ตัดที่ 500 ตัวอักษรตอน insert. ดู log ผ่าน <code>get_prompt_log</code> หรือใน info popover (แสดงเป็น timeline)</li>
        <li><strong>tokens_used</strong> — optional, token ที่ client ใช้ทั้งหมด (input + output รวมกัน) สำหรับ track cost</li>
        <li><strong>project</strong> — group key เช่น repo name → ใช้ group ใน sidebar</li>
        <li><strong>tags</strong> (knowledge) vs <strong>keywords</strong> (page) — tags ใช้จัดหมวด knowledge และแก้ได้จาก info popover <Kbd>i</Kbd> ใน portal; keywords คือคำค้นเพิ่มให้ page ใช้ทำให้หน้าถูกค้นเจอด้วยคำที่ไม่มีในเนื้อหา (คำพ้อง ตัวย่อ หรืออีกภาษาหนึ่ง)</li>
      </ul>

      <h3>เลือก block ให้ถูก — ใช้ prepared block ก่อน</h3>
      <p>
        WikiKai มี semantic block สำเร็จรูป 7 ตัว + markdown ปกติ. <strong>ใช้ <code>html-embed</code> เป็น last resort เท่านั้น</strong> — เมื่อ block สำเร็จรูปไม่พอ และ layout HTML custom ช่วยให้ผู้อ่านเข้าใจดีขึ้นจริง ๆ (gradient status card, decision matrix สีตามแถว/คอลัมน์, badges + flex layout, <code>&lt;details&gt;</code> accordion, inline SVG, iframe). prepared block อ่านถูกกว่า (ไม่มี inline-style noise), มี tooling ครบ (<code>find_table_rows</code>, <code>get_table_rows</code>, chart re-themes), render สม่ำเสมอ light/dark theme.
      </p>
      <table>
        <thead><tr><th>อยากแสดง…</th><th>ใช้</th></tr></thead>
        <tbody>
          <tr><td>Flow, sequence, ER, gantt, state, mindmap</td><td><code>```mermaid</code></td></tr>
          <tr><td>ตัวเลข / กราฟเปรียบเทียบ / trend</td><td><code>```chart</code> · <code>```chart-grid</code></td></tr>
          <tr><td>KPI, headline ตัวเลขใหญ่ ๆ</td><td><code>```stats</code></td></tr>
          <tr><td>ขั้นตอน / how-to / runbook</td><td><code>```steps</code></td></tr>
          <tr><td>ตาราง</td><td><strong>markdown table ปกติ</strong> — ได้ <code>@N</code>, <code>[ ]</code> ใน cell, <code>find_table_rows</code></td></tr>
          <tr><td>Gallery 4+ ภาพเรียงกัน</td><td><code>```images</code></td></tr>
          <tr><td>รหัสผ่าน / token / key ที่ควรอยู่คู่เอกสาร</td><td><code>```secret</code> — ผ่าน <code>seal_secret</code>, ปุ่ม 🔒 ถอดรหัสในเบราว์เซอร์ด้วย key ของผู้อ่าน</td></tr>
          <tr><td>ภาพเดี่ยว inline / ใน prose / ใน cell ตาราง</td><td>markdown <code>{`![alt](src "WxH")`}</code> — drag-resize + lightbox ในตัว</td></tr>
          <tr><td>Layout พิเศษ — สีตาม row/col, gradient card, badge, <code>&lt;details&gt;</code>, SVG, iframe</td><td><code>```html-embed</code> (last resort)</td></tr>
        </tbody>
      </table>

      <h3>การอ่านแบบประหยัด token (default ทำให้อยู่แล้ว)</h3>
      <p>
        3 จุดประหยัด ทุกตัวเป็น opt-out (default คือ path ที่ถูกที่สุด):
      </p>
      <ul>
        <li><strong><code>read_page({"{ page_id }"})</code> — summary เป็น default</strong>. rich block + ตารางที่มี annotation ทั้งหมดยุบเป็นบรรทัด <code>[@N kind 25 lines: caption]</code> เดียว (หรือ <code>[@N table 12r × 3c: caption]</code>). AI เห็นโครงสร้างหน้า + caption ของทุก block + line count โดยไม่ต้องจ่ายค่า diagram source / chart JSON / table rows. <strong>`hash` หาย</strong> — ส่ง <code>mode: "full"</code> เมื่อจะแก้ไข.</li>
        <li><strong><code>get_block({"{ summary: true }"})</code></strong> — คืน caption + kind + line range เท่านั้น (ไม่มี source/inner). สำหรับตารางได้ <code>columns</code> + <code>row_count</code> ด้วย. ใช้ตอบ "@47 คืออะไร" โดยไม่ดึง body.</li>
        <li><strong>ตัด inline <code>style="..."</code></strong> — default สำหรับ <code>html-embed</code> ทุก body ที่คืนจาก <code>get_block</code> หรือ <code>read_page</code>. ประหยัด 50–70% ต่อ block. ส่ง <code>include_styles: true</code> ตอนทำงานกับ design. <code>hash</code> หายเมื่อมีการ strip — re-read ด้วย <code>include_styles: true</code> ก่อน <code>edit_lines</code>.</li>
      </ul>
      <p style={{ color: "var(--text-2)", fontSize: 12 }}>
        จับคู่กับ <strong>caption</strong>: เขียน <code>{`{@123 "คำอธิบายสั้น ๆ"}`}</code> บนทุก block ที่ไม่ใช่เรื่องเล็ก — 3 จุดประหยัดข้างบนจะใช้ประโยชน์ได้เต็มที่ (block ที่ไม่มี caption ใน summary mode จะเห็นแค่ <code>[@123 mermaid]</code> ซึ่ง AI ตัดสินใจไม่ได้ว่าจะ fetch หรือไม่).
      </p>

      <h3>Workflow ที่แนะนำ</h3>
      <ol>
        <li>
          <strong>สแกน example แบบประหยัด token:</strong> <code>get_example({"{ kind: 'full', outline_only: true }"})</code> →
          ได้ heading list + total_lines เท่านั้น (ไม่มี body — ถูกกว่า full ~10 เท่า)
        </li>
        <li>
          <strong>อ่านเฉพาะส่วนที่ต้องการ:</strong> ดู outline แล้วเลือก heading ที่ line N →{" "}
          <code>get_example({"{ kind: 'full', line_start: N, line_end: N+20 }"})</code>
        </li>
        <li><strong>สร้าง:</strong> <code>add_knowledge</code> พร้อม <code>first_page</code> ตั้งต้น 1 หน้า — ใส่ session_id + user_prompt</li>
        <li><strong>เพิ่มหน้า:</strong> <code>add_page</code> ทีละหัวข้อ — 1 หน้า = 1 หัวข้อใหญ่</li>
        <li><strong>กลับมาแก้ทีหลัง:</strong> <code>get_outline</code> เพื่อสแกน → <code>read_page</code> เฉพาะส่วน → <code>edit_section</code> ถ้าจะเปลี่ยน body. หรือถ้า user อ้าง block ด้วย id ("อัพเดต @47") → <code>get_block({"{ id: 47 }"})</code> → <code>read_page</code> เอา hash ใหม่ → <code>edit_lines</code></li>
        <li><strong>ค้นย้อน:</strong> <code>search</code> หาจุดที่เกี่ยวข้อง → ทำงานต่อตรงจุดนั้น</li>
      </ol>
      <p>
        🎓 เอกสาร <code>📘 คู่มือใช้งาน WikiKai — Tutorial</code> (URL <code>/&amp;4</code>)
        เป็น live example แบบ render เต็มที่ใช้ fence ทุกแบบ — เรียกผ่าน{" "}
        <code>get_outline({"{ knowledge_id: 4 }"})</code> + <code>read_page({"{ page_id: N, line_start, line_end }"})</code>
        ก็ดูได้เป็นส่วน ๆ
      </p>

      <h3>ตัวอย่างเรียก (TypeScript SDK)</h3>
      <pre><code>{`import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from
  "@modelcontextprotocol/sdk/client/streamableHttp.js";

const c = new Client({ name: "demo", version: "0" });
await c.connect(new StreamableHTTPClientTransport(
  new URL("http://<your-lan-ip>:3939/mcp")
));

await c.callTool({
  name: "add_knowledge",
  arguments: {
    title: "My architecture notes",
    project: "myrepo",
    session_id: "550e8400-...",
    user_prompt: "อธิบาย architecture หน่อย",
    tokens_used: 1240,
    first_page: {
      title: "Overview",
      content: "# Hi\\n\\n\\\`\\\`\\\`mermaid\\nflowchart LR\\n  A-->B\\n\\\`\\\`\\\`"
    }
  }
});`}</code></pre>
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd>{children}</kbd>;
}
