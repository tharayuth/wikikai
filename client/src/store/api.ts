import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import { applyMove } from "../lib/taskBoard";
import { applyNoteMove } from "../lib/notes";

// ─── Types mirrored from server ───
export interface KnowledgeMeta {
  id: number;
  title: string;
  project: string | null;
  session_id: string | null;
  user_prompt: string | null;
  tokens_used: number | null;
  tags: string[];
  author: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  url: string;
  /** Whether a public share link is currently enabled. Web-only field —
   *  the server derives it per request; the token itself is not sent. */
  shared: boolean;
}

export interface PageMeta {
  id: number;
  knowledge_id: number;
  position: number;
  title: string;
  summary: string | null;
  keywords: string[];
  created_at: string;
  updated_at: string;
  version: number;
  line_count: number;
  url: string;
  /** True when the page is soft-archived (hidden, not deleted). */
  archived: boolean;
}

export interface KnowledgeWithPages extends KnowledgeMeta {
  pages: PageMeta[];
}

/** Public-share state for a knowledge. `share_token`/`url` are non-null only
 *  while sharing is enabled. Returned by the edit-gated share endpoints. */
export interface ShareStatus {
  shared: boolean;
  share_token: string | null;
  url: string | null;
  /** When true the link asks for one of `users` before showing anything. */
  protected: boolean;
  users: ShareUser[];
}

/** A throwaway reader credential for one shared knowledge — unrelated to
 *  portal accounts. Mirrors `ShareUser` in `src/store/shareUsers.ts`. */
export interface ShareUser {
  id: number;
  knowledge_id: number;
  username: string;
  expires_at: string | null;
  created_at: string;
  expired: boolean;
}

export interface PageContent {
  id: number;
  knowledge_id: number;
  title: string;
  summary: string | null;
  keywords: string[];
  version: number;
  created_at: string;
  updated_at: string;
  total_lines: number;
  content: string;
  archived?: boolean;
}

export interface SearchHit {
  knowledge_id: number;
  knowledge_title: string;
  project: string | null;
  page_id: number;
  page_position: number;
  page_title: string;
  line: number;
  heading: {
    level: number;
    text: string;
    line: number;
    id: string;
  } | null;
  snippet: string;
  score: number;
  url: string;
  /** Query terms this page matched, rarest first. */
  matched_terms: string[];
  /** Share of the query's terms this page matched, 0–1. */
  match_ratio: number;
  /** Set when the hit came from an `@N` block-id lookup. */
  block_id?: number;
}

export interface TaskSearchHit {
  id: number;
  project_id: number;
  project: string;
  title: string;
  status: string;
  column: string;
  archived: boolean;
  snippet: string;
  matched_terms: string[];
  match_ratio: number;
  url: string;
}

export interface NoteSearchHit {
  id: number;
  project_id: number;
  project: string;
  title: string;
  archived: boolean;
  snippet: string;
  matched_terms: string[];
  match_ratio: number;
  url: string;
}

export interface SearchResponse {
  hits: SearchHit[];
  total: number;
  tasks: TaskSearchHit[];
  tasks_total: number;
  notes: NoteSearchHit[];
  notes_total: number;
}

export interface KnowledgeListQuery {
  project?: string;
  session_id?: string;
  tag?: string;
  search?: string;
  limit?: number;
}

export interface PromptLogEntry {
  id: number;
  knowledge_id: number;
  page_id: number | null;
  page_version: number | null;
  tool_name: string | null;
  prompt: string;
  created_at: string;
}

export interface AuthUser {
  id: number;
  email: string;
  display_name: string;
  is_admin: boolean;
  created_at: string;
  last_login_at: string | null;
  /** Personal MCP API token. Send as `Authorization: Bearer <token>`
   *  in MCP client configs. Regenerate to invalidate any previously
   *  configured copies. Only the owner sees this — the field is only
   *  present in `/api/auth/me` for the current session's user. */
  mcp_token: string | null;
}

export interface AuthMeResponse {
  user: AuthUser | null;
  auth_enabled: boolean;
}

export interface ActivityLogEntry {
  id: number;
  created_at: string;
  source: "mcp" | "web";
  tool_name: string | null;
  action: "add" | "edit" | "delete" | "reorder" | "toggle" | "caption" | "upload" | "resize";
  target: "knowledge" | "page" | "block" | "image" | "task" | "board_task" | "task_comment" | "board_module" | "board_column" | "note" | "milestone" | "file" | "app";
  knowledge_id: number | null;
  knowledge_title: string | null;
  page_id: number | null;
  page_title: string | null;
  block_id: number | null;
  block_caption: string | null;
  project_id: number | null;
  task_id: number | null;
  task_title: string | null;
  user_id: number | null;
  user_name: string | null;
}

export interface ActivityLogResponse {
  entries: ActivityLogEntry[];
  total: number;
}

/** Mirrors `CalendarDay` in src/store/calendar.ts. */
export interface CalendarPage {
  id: number;
  title: string;
  position: number;
  created: boolean;
  count: number;
  archived: boolean;
}

export interface CalendarDay {
  date: string;
  knowledge: { id: number; title: string; pages: CalendarPage[] }[];
}

export interface ProjectCalendarResponse {
  project: { id: number; name: string };
  from: string;
  to: string;
  tz: string;
  days: CalendarDay[];
}

export interface PromptLogResponse {
  knowledge_id: number;
  total: number;
  entries: PromptLogEntry[];
}

export interface ProjectPermission {
  project: string;
  level: "view" | "edit";
}

// ─── Tasks ───
export type TaskStatus = "todo" | "doing" | "review" | "done";

export interface TaskMember {
  id: number;
  display_name: string;
}

export interface TaskLink {
  id: number;
  url: string;
  label: string | null;
}

export interface TaskRow {
  id: number;
  project_id: number;
  title: string;
  status: TaskStatus;
  module_id: number;
  module: string;
  /** Null in the locked column of its status. */
  column_id: number | null;
  column: string;
  milestone_id: number | null;
  milestone: string | null;
  position: number;
  assignee: TaskMember | null;
  start_date: string | null;
  due_date: string | null;
  labels: string[];
  blocked_reason: string | null;
  comment_count: number;
  version: number;
  updated_at: string;
  archived: boolean;
}

export interface TaskComment {
  id: number;
  task_id: number;
  body: string;
  html: string;
  /** Written by an agent, acting as `author`. */
  ai: boolean;
  author: TaskMember | null;
  created_at: string;
  edited_at: string | null;
  can_edit: boolean;
  can_delete: boolean;
}

export interface TaskDetail extends TaskRow {
  project: string;
  description: string;
  session_id: string | null;
  links: TaskLink[];
  created_by: number | null;
  created_at: string;
}

export interface TaskColumn {
  id: number;
  module_id: number;
  name: string;
  status: TaskStatus;
  position: number;
}

export interface TaskModule {
  id: number;
  project_id: number;
  name: string;
  position: number;
  /** For whoever works on the board, people and agents. Empty when there are none. */
  instructions: string;
  instructions_version: number;
  /** Its instructions apply to every board, so it cannot be deleted. */
  is_general: boolean;
  /** Archived tasks included, because it drives the delete guard. */
  task_count: number;
  columns: TaskColumn[];
}

export interface Milestone {
  id: number;
  project_id: number;
  name: string;
  date: string;
  done: boolean;
  /** Not counting archived tasks. */
  task_count: number;
  done_count: number;
}

// ─── Files ───

export type FileType = "image" | "video" | "pdf" | "other";

export interface FileFolder {
  id: number;
  parent_id: number | null;
  name: string;
  /** `Documents` and the folder of each document: not renamed, moved or deleted. */
  locked: boolean;
  /** Set on a document's own folder. */
  knowledge_id: number | null;
}

export interface ProjectFile {
  id: number;
  folder_id: number | null;
  name: string;
  type: FileType;
  /** Images can be shown in a page as they are; the rest need a ```file card. */
  kind: "image" | "file";
  mime: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  src: string;
  added_by: string | null;
  created_at: string;
  used_by: { documents: number[]; pages: number[]; tasks: number[]; apps: number[] };
}

/** A small web app: a set of files opened as one thing at `/app/<id>`. */
export interface ProjectApp {
  id: number;
  project_id: number;
  folder_id: number | null;
  name: string;
  description: string | null;
  version: number;
  file_count: number;
  size_bytes: number;
  added_by: string | null;
  created_at: string;
  updated_at: string;
  used_by: { documents: number[]; pages: number[]; tasks: number[]; elsewhere: number };
}

export interface FileCount {
  count: number;
  bytes: number;
}

export interface ProjectFileTree {
  can_edit: boolean;
  folders: FileFolder[];
  files: ProjectFile[];
  apps: ProjectApp[];
  totals: FileCount & { by_type: Record<FileType, FileCount>; unused: FileCount };
}

export interface ProjectFileInfo extends ProjectFile {
  project_id: number;
  path: string;
  /** Relative to the server's data directory. */
  storage_path: string;
  used_in: UsedIn & { apps: { id: number; name: string }[] };
}

export interface UsedIn {
  pages: {
    page_id: number;
    page_title: string;
    knowledge_id: number;
    knowledge_title: string;
    archived: boolean;
  }[];
  tasks: { id: number; title: string }[];
}

export interface ProjectAppInfo extends ProjectApp {
  /** Path of its folder, empty at the top level. */
  folder: string;
  /** The link people use. */
  url: string;
  /** Where the current version runs. */
  view_url: string;
  files: { path: string; size_bytes: number }[];
  /** Newest first. */
  versions: { version: number; note: string | null; by: string | null; created_at: string }[];
  /** `elsewhere` counts pages and tasks of other projects. */
  used_in: UsedIn & { elsewhere: number };
}

// ─── Notes ───
export type NoteColor = "default" | "red" | "amber" | "green" | "cyan" | "blue" | "purple";
export type NoteState = "active" | "archived" | "trashed";

export interface NoteItem {
  id: number;
  text: string;
  checked: boolean;
}

export interface Note {
  id: number;
  project_id: number;
  title: string;
  body: string;
  /** Non-null makes it a checklist. */
  items: NoteItem[] | null;
  color: NoteColor;
  labels: string[];
  pinned: boolean;
  position: number;
  version: number;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  archived: boolean;
  trashed: boolean;
}

export interface NoteInput {
  title?: string;
  body?: string;
  items?: { id?: number; text: string; checked: boolean }[] | null;
  color?: NoteColor;
  labels?: string[];
  pinned?: boolean;
}

export interface NotePatch extends NoteInput {
  expected_version?: number;
  archived?: boolean;
  trashed?: boolean;
}

export interface ProjectModulesResponse {
  can_edit: boolean;
  modules: TaskModule[];
}

export type BoardItemPatch = { name: string } | { move: "left" | "right" };

export interface ProjectTasksResponse {
  project: { id: number; name: string };
  can_edit: boolean;
  tasks: TaskRow[];
}

export interface TaskPatch {
  expected_version: number;
  title?: string;
  description?: string;
  status?: TaskStatus;
  module_id?: number;
  column_id?: number | null;
  milestone_id?: number | null;
  assignee_id?: number | null;
  start_date?: string | null;
  due_date?: string | null;
  labels?: string[];
  session_id?: string | null;
  blocked_reason?: string | null;
  add_links?: { url: string; label?: string }[];
  remove_link_ids?: number[];
  archived?: boolean;
}

export const portalApi = createApi({
  reducerPath: "portalApi",
  baseQuery: fetchBaseQuery({ baseUrl: "/api/" }),
  tagTypes: [
    "Knowledge",
    "KnowledgeList",
    "Page",
    "PageRendered",
    "Revisions",
    "Projects",
    "PromptLog",
    "ActivityLog",
    "Auth",
    "Permissions",
    "Share",
    "Tasks",
    "Task",
    "Modules",
    "Milestones",
    "Notes",
    "Note",
    "ProjectFiles",
    "ProjectFile",
  ],
  endpoints: (builder) => ({
    listProjects: builder.query<
      {
        projects: {
          id: number | null;
          name: string;
          /** Lucide name of the chosen icon, or null. */
          icon: string | null;
          /** Its drawing, for `ProjectIcon`. */
          icon_svg: string | null;
          count: number;
          registered: boolean;
          open_tasks: number;
          done_tasks: number;
          earliest_due: string | null;
          earliest_start: string | null;
          milestone_count: number;
          note_count: number;
          file_count: number;
        }[];
      },
      void
    >({
      query: () => "projects",
      providesTags: [{ type: "Projects", id: "LIST" }],
    }),
    addProject: builder.mutation<
      { name: string; created_at: string },
      { name: string }
    >({
      query: (body) => ({ url: "projects", method: "POST", body }),
      invalidatesTags: [{ type: "Projects", id: "LIST" }],
    }),
    removeProject: builder.mutation<
      { name: string; removed: boolean },
      { name: string }
    >({
      query: ({ name }) => ({
        url: `projects/${encodeURIComponent(name)}`,
        method: "DELETE",
      }),
      invalidatesTags: [{ type: "Projects", id: "LIST" }],
    }),
    setProjectIcon: builder.mutation<
      { id: number; name: string; icon: string | null },
      { project: string; icon: string | null }
    >({
      query: ({ project, icon }) => ({
        url: `projects/${encodeURIComponent(project)}/icon`,
        method: "PUT",
        body: { icon },
      }),
      invalidatesTags: [{ type: "Projects", id: "LIST" }],
    }),
    searchProjectIcons: builder.query<{ icons: { name: string; svg: string }[] }, string>({
      query: (q) => ({ url: "project-icons", params: q ? { q } : {} }),
    }),
    renameProject: builder.mutation<
      { name: string },
      { oldName: string; name: string }
    >({
      query: ({ oldName, name }) => ({
        url: `projects/${encodeURIComponent(oldName)}`,
        method: "PATCH",
        body: { name },
      }),
      // Both the project list (badge id map) and every knowledge row's
      // project label change, so refresh both.
      invalidatesTags: [
        { type: "Projects", id: "LIST" },
        { type: "KnowledgeList", id: "LIST" },
      ],
    }),
    addKnowledge: builder.mutation<
      KnowledgeMeta,
      { title: string; project: string; tags?: string[]; author?: string }
    >({
      query: (body) => ({ url: "knowledge", method: "POST", body }),
      invalidatesTags: [
        { type: "KnowledgeList", id: "LIST" },
        { type: "Projects", id: "LIST" },
      ],
    }),

    addPage: builder.mutation<
      {
        id: number;
        knowledge_id: number;
        position: number;
        url: string;
        created_at: string;
      },
      {
        knowledge_id: number;
        title: string;
        content?: string;
        position?: number;
        summary?: string;
        keywords?: string[];
      }
    >({
      query: ({ knowledge_id, ...body }) => ({
        url: `knowledge/${knowledge_id}/pages`,
        method: "POST",
        body,
      }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Knowledge", id: arg.knowledge_id },
        { type: "KnowledgeList", id: "LIST" },
        { type: "Page", id: "TITLES" },
      ],
    }),

    listPageTitles: builder.query<
      {
        knowledge_id: number;
        id: number;
        position: number;
        title: string;
        archived: boolean;
      }[],
      void
    >({
      query: () => "page-titles",
      providesTags: [{ type: "Page", id: "TITLES" }],
    }),

    listKnowledge: builder.query<KnowledgeMeta[], KnowledgeListQuery | void>({
      query: (params) => ({
        url: "knowledge",
        params: { limit: 500, ...(params ?? {}) },
      }),
      providesTags: (result) =>
        result
          ? [
              { type: "KnowledgeList", id: "LIST" },
              ...result.map((k) => ({ type: "Knowledge" as const, id: k.id })),
            ]
          : [{ type: "KnowledgeList", id: "LIST" }],
    }),

    getKnowledge: builder.query<KnowledgeWithPages, number>({
      query: (id) => `knowledge/${id}`,
      providesTags: (_r, _e, id) => [{ type: "Knowledge", id }],
    }),

    getPromptLog: builder.query<PromptLogResponse, number>({
      query: (id) => `knowledge/${id}/prompts`,
      providesTags: (_r, _e, id) => [{ type: "PromptLog", id }],
    }),

    getAuthMe: builder.query<AuthMeResponse, void>({
      query: () => "auth/me",
      providesTags: [{ type: "Auth", id: "ME" }],
    }),

    login: builder.mutation<
      { user: AuthUser },
      { email: string; password: string }
    >({
      query: (body) => ({ url: "auth/login", method: "POST", body }),
      invalidatesTags: [{ type: "Auth", id: "ME" }],
    }),

    logout: builder.mutation<{ ok: true }, void>({
      query: () => ({ url: "auth/logout", method: "POST" }),
      invalidatesTags: [
        { type: "Auth", id: "ME" },
        { type: "KnowledgeList", id: "LIST" },
      ],
    }),

    regenerateMcpToken: builder.mutation<{ mcp_token: string }, void>({
      query: () => ({
        url: "auth/regenerate-mcp-token",
        method: "POST",
      }),
      invalidatesTags: [{ type: "Auth", id: "ME" }],
    }),

    // ───── Admin user management ─────
    listAdminUsers: builder.query<{ users: AuthUser[] }, void>({
      query: () => "admin/users",
      providesTags: [{ type: "Auth", id: "USERS" }],
    }),

    createAdminUser: builder.mutation<
      { user: AuthUser },
      {
        email: string;
        password: string;
        display_name: string;
        is_admin?: boolean;
      }
    >({
      query: (body) => ({ url: "admin/users", method: "POST", body }),
      invalidatesTags: [{ type: "Auth", id: "USERS" }],
    }),

    updateAdminUser: builder.mutation<
      { user: AuthUser },
      {
        id: number;
        email?: string;
        password?: string;
        display_name?: string;
        is_admin?: boolean;
      }
    >({
      query: ({ id, ...body }) => ({
        url: `admin/users/${id}`,
        method: "PATCH",
        body,
      }),
      invalidatesTags: [{ type: "Auth", id: "USERS" }, { type: "Auth", id: "ME" }],
    }),

    deleteAdminUser: builder.mutation<{ ok: true }, number>({
      query: (id) => ({ url: `admin/users/${id}`, method: "DELETE" }),
      invalidatesTags: [{ type: "Auth", id: "USERS" }],
    }),

    regenerateUserMcpToken: builder.mutation<
      { mcp_token: string },
      number
    >({
      query: (id) => ({
        url: `admin/users/${id}/regenerate-mcp-token`,
        method: "POST",
      }),
      invalidatesTags: [{ type: "Auth", id: "USERS" }],
    }),

    listUserPermissions: builder.query<
      { permissions: ProjectPermission[] },
      number /* userId */
    >({
      query: (userId) => `admin/users/${userId}/permissions`,
      providesTags: (_r, _e, userId) => [{ type: "Permissions", id: userId }],
    }),

    updateUserPermissions: builder.mutation<
      { ok: true },
      { userId: number; permissions: ProjectPermission[] }
    >({
      query: ({ userId, permissions }) => ({
        url: `admin/users/${userId}/permissions`,
        method: "PUT",
        body: { permissions },
      }),
      invalidatesTags: (_r, _e, { userId }) => [
        { type: "Permissions", id: userId },
      ],
    }),

    getProjectCalendar: builder.query<
      ProjectCalendarResponse,
      { projectId: number; from: string; to: string; tz: string }
    >({
      query: ({ projectId, from, to, tz }) =>
        `projects/${projectId}/calendar?${new URLSearchParams({ from, to, tz })}`,
      // Every create/edit writes an activity row, which fires the
      // `activity-logged` SSE event that invalidates this tag.
      providesTags: [{ type: "ActivityLog", id: "LIST" }],
    }),

    // The Board and Calendar share one cache entry through the `{ projectId }`
    // argument. moveTask's optimistic update patches exactly that entry.
    listProjectTasks: builder.query<ProjectTasksResponse, { projectId: number; includeArchived?: boolean }>({
      query: ({ projectId, includeArchived }) => ({
        url: `projects/${projectId}/tasks`,
        params: includeArchived ? { include_archived: 1 } : undefined,
      }),
      providesTags: (_r, _e, arg) => [{ type: "Tasks", id: arg.projectId }],
    }),

    listProjectMembers: builder.query<{ members: TaskMember[] }, number>({
      query: (projectId) => `projects/${projectId}/members`,
    }),

    getTask: builder.query<TaskDetail, number>({
      query: (id) => `tasks/${id}`,
      providesTags: (_r, _e, id) => [{ type: "Task", id }],
    }),

    getTaskRendered: builder.query<string, number>({
      query: (id) => ({ url: `tasks/${id}/rendered`, responseHandler: (r) => r.text() }),
      providesTags: (_r, _e, id) => [{ type: "Task", id }],
    }),

    /** Oldest first. */
    listTaskComments: builder.query<{ comments: TaskComment[] }, number>({
      query: (taskId) => `tasks/${taskId}/comments`,
      providesTags: (_r, _e, id) => [{ type: "Task", id }],
    }),

    addTaskComment: builder.mutation<TaskComment, { taskId: number; projectId: number; body: string }>({
      query: ({ taskId, body }) => ({ url: `tasks/${taskId}/comments`, method: "POST", body: { body } }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Tasks", id: arg.projectId },
        { type: "Task", id: arg.taskId },
      ],
    }),

    editTaskComment: builder.mutation<TaskComment, { id: number; taskId: number; body: string }>({
      query: ({ id, body }) => ({ url: `task-comments/${id}`, method: "PATCH", body: { body } }),
      invalidatesTags: (_r, _e, arg) => [{ type: "Task", id: arg.taskId }],
    }),

    deleteTaskComment: builder.mutation<{ deleted: boolean }, { id: number; taskId: number; projectId: number }>({
      query: ({ id }) => ({ url: `task-comments/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Tasks", id: arg.projectId },
        { type: "Task", id: arg.taskId },
      ],
    }),

    addTask: builder.mutation<
      TaskDetail,
      {
        projectId: number;
        title: string;
        moduleId?: number;
        columnId?: number | null;
        startDate?: string;
        dueDate?: string;
      }
    >({
      query: ({ projectId, title, moduleId, columnId, startDate, dueDate }) => ({
        url: `projects/${projectId}/tasks`,
        method: "POST",
        body: { title, module_id: moduleId, column_id: columnId, start_date: startDate, due_date: dueDate },
      }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Tasks", id: arg.projectId },
        { type: "Modules", id: arg.projectId },
      ],
    }),

    updateTask: builder.mutation<TaskDetail, { id: number; projectId: number; patch: TaskPatch }>({
      query: ({ id, patch }) => ({ url: `tasks/${id}`, method: "PATCH", body: patch }),
      // Dates move at once, so a dragged Gantt bar stays where it was dropped. The
      // reply's version goes in too, so a second drag right after does not go stale.
      async onQueryStarted({ id, projectId, patch }, { dispatch, queryFulfilled }) {
        if (patch.start_date === undefined && patch.due_date === undefined) return;
        const edit = (change: (task: TaskRow) => void) =>
          dispatch(
            portalApi.util.updateQueryData("listProjectTasks", { projectId }, (draft) => {
              const task = draft.tasks.find((t) => t.id === id);
              if (task) change(task);
            }),
          );
        const optimistic = edit((task) => {
          if (patch.start_date !== undefined) task.start_date = patch.start_date;
          if (patch.due_date !== undefined) task.due_date = patch.due_date;
        });
        try {
          const { data } = await queryFulfilled;
          edit((task) => {
            task.version = data.version;
          });
        } catch {
          optimistic.undo();
        }
      },
      invalidatesTags: (_r, _e, arg) => [
        { type: "Tasks", id: arg.projectId },
        { type: "Task", id: arg.id },
        { type: "Modules", id: arg.projectId },
        { type: "Milestones", id: arg.projectId },
      ],
    }),

    moveTask: builder.mutation<
      TaskDetail,
      {
        id: number;
        projectId: number;
        status: TaskStatus;
        columnId: number | null;
        beforeId: number | null;
        expectedVersion: number;
      }
    >({
      query: ({ id, status, columnId, beforeId, expectedVersion }) => ({
        url: `tasks/${id}/move`,
        method: "POST",
        body: { status, column_id: columnId, before_id: beforeId, expected_version: expectedVersion },
      }),
      // Move the card at once and restore it if the server refuses. The tags
      // below refetch in both cases, so a stale board corrects itself.
      async onQueryStarted({ id, projectId, status, columnId, beforeId }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          portalApi.util.updateQueryData("listProjectTasks", { projectId }, (draft) => {
            draft.tasks = applyMove(draft.tasks, id, status, columnId, beforeId);
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
      invalidatesTags: (_r, _e, arg) => [
        { type: "Tasks", id: arg.projectId },
        { type: "Task", id: arg.id },
      ],
    }),

    deleteTask: builder.mutation<{ deleted: boolean }, { id: number; projectId: number }>({
      query: ({ id }) => ({ url: `tasks/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Tasks", id: arg.projectId },
        { type: "Modules", id: arg.projectId },
      ],
    }),

    listProjectMilestones: builder.query<{ can_edit: boolean; milestones: Milestone[] }, number>({
      query: (projectId) => `projects/${projectId}/milestones`,
      providesTags: (_r, _e, projectId) => [{ type: "Milestones", id: projectId }],
    }),

    addMilestone: builder.mutation<Milestone, { projectId: number; name: string; date: string }>({
      query: ({ projectId, name, date }) => ({
        url: `projects/${projectId}/milestones`,
        method: "POST",
        body: { name, date },
      }),
      invalidatesTags: (_r, _e, arg) => [{ type: "Milestones", id: arg.projectId }],
    }),

    updateMilestone: builder.mutation<
      Milestone,
      { id: number; projectId: number; patch: { name?: string; date?: string; done?: boolean } }
    >({
      query: ({ id, patch }) => ({ url: `milestones/${id}`, method: "PATCH", body: patch }),
      // Moves at once, so a dragged diamond stays where it was dropped.
      async onQueryStarted({ id, projectId, patch }, { dispatch, queryFulfilled }) {
        const optimistic = dispatch(
          portalApi.util.updateQueryData("listProjectMilestones", projectId, (draft) => {
            const milestone = draft.milestones.find((m) => m.id === id);
            if (milestone) Object.assign(milestone, patch);
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          optimistic.undo();
        }
      },
      invalidatesTags: (_r, _e, arg) => [
        { type: "Milestones", id: arg.projectId },
        { type: "Tasks", id: arg.projectId },
      ],
    }),

    deleteMilestone: builder.mutation<{ deleted: boolean }, { id: number; projectId: number }>({
      query: ({ id }) => ({ url: `milestones/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Milestones", id: arg.projectId },
        { type: "Tasks", id: arg.projectId },
      ],
    }),

    listProjectModules: builder.query<ProjectModulesResponse, number>({
      query: (projectId) => `projects/${projectId}/modules`,
      providesTags: (_r, _e, projectId) => [{ type: "Modules", id: projectId }],
    }),

    addModule: builder.mutation<{ id: number; name: string }, { projectId: number; name: string }>({
      query: ({ projectId, name }) => ({ url: `projects/${projectId}/modules`, method: "POST", body: { name } }),
      invalidatesTags: (_r, _e, arg) => [{ type: "Modules", id: arg.projectId }],
    }),

    updateModule: builder.mutation<{ id: number }, { id: number; projectId: number; patch: BoardItemPatch }>({
      query: ({ id, patch }) => ({ url: `modules/${id}`, method: "PATCH", body: patch }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Modules", id: arg.projectId },
        { type: "Tasks", id: arg.projectId },
      ],
    }),

    setBoardInstructions: builder.mutation<
      Pick<TaskModule, "instructions" | "instructions_version">,
      { id: number; projectId: number; text: string; expectedVersion: number }
    >({
      query: ({ id, text, expectedVersion }) => ({
        url: `modules/${id}/instructions`,
        method: "PUT",
        body: { text, expected_version: expectedVersion },
      }),
      // At once, or the old text would show until the list is fetched again.
      async onQueryStarted({ id, projectId }, { dispatch, queryFulfilled }) {
        const saved = await queryFulfilled.catch(() => null);
        if (!saved) return;
        const { instructions, instructions_version } = saved.data;
        dispatch(
          portalApi.util.updateQueryData("listProjectModules", projectId, (cached) => {
            const module = cached.modules.find((m) => m.id === id);
            if (module) Object.assign(module, { instructions, instructions_version });
          }),
        );
      },
      invalidatesTags: (_r, _e, arg) => [{ type: "Modules", id: arg.projectId }],
    }),

    deleteModule: builder.mutation<{ deleted: boolean }, { id: number; projectId: number }>({
      query: ({ id }) => ({ url: `modules/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [{ type: "Modules", id: arg.projectId }],
    }),

    addColumn: builder.mutation<
      TaskColumn,
      { moduleId: number; projectId: number; name: string; status: TaskStatus }
    >({
      query: ({ moduleId, name, status }) => ({
        url: `modules/${moduleId}/columns`,
        method: "POST",
        body: { name, status },
      }),
      invalidatesTags: (_r, _e, arg) => [{ type: "Modules", id: arg.projectId }],
    }),

    updateColumn: builder.mutation<TaskColumn, { id: number; projectId: number; patch: BoardItemPatch }>({
      query: ({ id, patch }) => ({ url: `columns/${id}`, method: "PATCH", body: patch }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Modules", id: arg.projectId },
        { type: "Tasks", id: arg.projectId },
      ],
    }),

    deleteColumn: builder.mutation<{ deleted: boolean }, { id: number; projectId: number }>({
      query: ({ id }) => ({ url: `columns/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Modules", id: arg.projectId },
        { type: "Tasks", id: arg.projectId },
      ],
    }),

    listProjectNotes: builder.query<{ can_edit: boolean; notes: Note[] }, { projectId: number; state: NoteState }>({
      query: ({ projectId, state }) => ({ url: `projects/${projectId}/notes`, params: { state } }),
      providesTags: (_r, _e, arg) => [{ type: "Notes", id: arg.projectId }],
    }),

    getNote: builder.query<{ can_edit: boolean; note: Note }, number>({
      query: (id) => `notes/${id}`,
      providesTags: (_r, _e, id) => [{ type: "Note", id }],
    }),

    addNote: builder.mutation<Note, { projectId: number; note: NoteInput }>({
      query: ({ projectId, note }) => ({ url: `projects/${projectId}/notes`, method: "POST", body: note }),
      invalidatesTags: (_r, _e, arg) => [{ type: "Notes", id: arg.projectId }],
    }),

    updateNote: builder.mutation<Note, { id: number; projectId: number; patch: NotePatch }>({
      query: ({ id, patch }) => ({ url: `notes/${id}`, method: "PATCH", body: patch }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Notes", id: arg.projectId },
        { type: "Note", id: arg.id },
      ],
    }),

    toggleNoteItem: builder.mutation<Note, { id: number; projectId: number; itemId: number; checked: boolean }>({
      query: ({ id, itemId, checked }) => ({ url: `notes/${id}/items/${itemId}`, method: "POST", body: { checked } }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Notes", id: arg.projectId },
        { type: "Note", id: arg.id },
      ],
    }),

    moveNote: builder.mutation<Note, { id: number; projectId: number; beforeId: number | null }>({
      query: ({ id, beforeId }) => ({ url: `notes/${id}/move`, method: "POST", body: { before_id: beforeId } }),
      // Move the card at once and restore it if the server refuses.
      async onQueryStarted({ id, projectId, beforeId }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          portalApi.util.updateQueryData("listProjectNotes", { projectId, state: "active" }, (draft) => {
            draft.notes = applyNoteMove(draft.notes, id, beforeId);
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
      invalidatesTags: (_r, _e, arg) => [{ type: "Notes", id: arg.projectId }],
    }),

    deleteNote: builder.mutation<{ deleted: boolean }, { id: number; projectId: number }>({
      query: ({ id }) => ({ url: `notes/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [{ type: "Notes", id: arg.projectId }],
    }),

    listProjectFiles: builder.query<ProjectFileTree, number>({
      query: (projectId) => `projects/${projectId}/files`,
      providesTags: (_r, _e, id) => [{ type: "ProjectFiles", id }],
    }),

    getProjectFile: builder.query<{ can_edit: boolean; file: ProjectFileInfo }, number>({
      query: (id) => `files/${id}`,
      providesTags: (_r, _e, id) => [{ type: "ProjectFile", id }],
    }),

    updateProjectFile: builder.mutation<
      ProjectFileInfo,
      { id: number; projectId: number; patch: { name?: string; folder_id?: number | null } }
    >({
      query: ({ id, patch }) => ({ url: `files/${id}`, method: "PATCH", body: patch }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "ProjectFiles", id: arg.projectId },
        { type: "ProjectFile", id: arg.id },
      ],
    }),

    deleteProjectFile: builder.mutation<{ deleted: boolean }, { id: number; projectId: number }>({
      query: ({ id }) => ({ url: `files/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "ProjectFiles", id: arg.projectId },
        { type: "Projects", id: "LIST" },
      ],
    }),

    getProjectApp: builder.query<{ can_edit: boolean; app: ProjectAppInfo }, number>({
      query: (id) => `apps/${id}`,
      providesTags: (_r, _e, id) => [{ type: "ProjectFile", id: `app-${id}` }],
    }),

    updateProjectApp: builder.mutation<
      ProjectAppInfo,
      { id: number; projectId: number; patch: { name?: string; folder_id?: number | null; restore?: number } }
    >({
      query: ({ id, patch }) => ({ url: `apps/${id}`, method: "PATCH", body: patch }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "ProjectFiles", id: arg.projectId },
        { type: "ProjectFile", id: `app-${arg.id}` },
      ],
    }),

    deleteProjectApp: builder.mutation<{ deleted: boolean }, { id: number; projectId: number }>({
      query: ({ id }) => ({ url: `apps/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "ProjectFiles", id: arg.projectId },
        { type: "Projects", id: "LIST" },
      ],
    }),

    addFileFolder: builder.mutation<FileFolder, { projectId: number; parentId: number | null; name: string }>({
      query: ({ projectId, parentId, name }) => ({
        url: `projects/${projectId}/folders`,
        method: "POST",
        body: { name, parent_id: parentId },
      }),
      invalidatesTags: (_r, _e, arg) => [{ type: "ProjectFiles", id: arg.projectId }],
    }),

    updateFileFolder: builder.mutation<
      FileFolder,
      { id: number; projectId: number; patch: { name?: string; parent_id?: number | null } }
    >({
      query: ({ id, patch }) => ({ url: `folders/${id}`, method: "PATCH", body: patch }),
      invalidatesTags: (_r, _e, arg) => [{ type: "ProjectFiles", id: arg.projectId }],
    }),

    deleteFileFolder: builder.mutation<{ deleted: boolean }, { id: number; projectId: number }>({
      query: ({ id }) => ({ url: `folders/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "ProjectFiles", id: arg.projectId },
        { type: "Projects", id: "LIST" },
      ],
    }),

    getActivityLog: builder.query<
      ActivityLogResponse,
      { limit?: number; offset?: number; knowledge_id?: number } | void
    >({
      query: (args) => {
        const params = new URLSearchParams();
        const a = args ?? {};
        if (a.limit != null) params.set("limit", String(a.limit));
        if (a.offset != null) params.set("offset", String(a.offset));
        if (a.knowledge_id != null)
          params.set("knowledge_id", String(a.knowledge_id));
        const q = params.toString();
        return q ? `activity?${q}` : "activity";
      },
      providesTags: [{ type: "ActivityLog", id: "LIST" }],
    }),

    deleteKnowledge: builder.mutation<{ id: number; deleted: true }, number>({
      query: (id) => ({ url: `knowledge/${id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, id) => [
        { type: "KnowledgeList", id: "LIST" },
        { type: "Knowledge", id },
        { type: "Projects", id: "LIST" },
      ],
    }),

    updateKnowledge: builder.mutation<
      { id: number; version: number; updated_at: string },
      { id: number; title?: string; project?: string | null; tags?: string[] }
    >({
      query: ({ id, ...body }) => ({
        url: `knowledge/${id}`,
        method: "PATCH",
        body,
      }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "KnowledgeList", id: "LIST" },
        { type: "Knowledge", id: arg.id },
        { type: "Projects", id: "LIST" },
        { type: "PromptLog", id: arg.id },
      ],
    }),

    getShareStatus: builder.query<ShareStatus, number>({
      query: (id) => `knowledge/${id}/share`,
      providesTags: (_r, _e, id) => [{ type: "Share", id }],
    }),
    enableShare: builder.mutation<ShareStatus, number>({
      query: (id) => ({ url: `knowledge/${id}/share`, method: "POST" }),
      // KnowledgeList + Knowledge carry the `shared` flag the sidebar and
      // topbar badges read, so they go stale with the Share status itself.
      invalidatesTags: (_r, _e, id) => [
        { type: "Share", id },
        { type: "Knowledge", id },
        { type: "KnowledgeList", id: "LIST" },
      ],
    }),
    rotateShare: builder.mutation<ShareStatus, number>({
      query: (id) => ({ url: `knowledge/${id}/share/rotate`, method: "POST" }),
      invalidatesTags: (_r, _e, id) => [
        { type: "Share", id },
        { type: "Knowledge", id },
        { type: "KnowledgeList", id: "LIST" },
      ],
    }),
    disableShare: builder.mutation<ShareStatus, number>({
      query: (id) => ({ url: `knowledge/${id}/share`, method: "DELETE" }),
      invalidatesTags: (_r, _e, id) => [
        { type: "Share", id },
        { type: "Knowledge", id },
        { type: "KnowledgeList", id: "LIST" },
      ],
    }),
    // Password gate on the share link. These only touch the Share status —
    // the sidebar badge shows "shared", not "protected".
    setShareProtected: builder.mutation<
      ShareStatus,
      { id: number; protected: boolean }
    >({
      query: ({ id, protected: on }) => ({
        url: `knowledge/${id}/share/protected`,
        method: "PUT",
        body: { protected: on },
      }),
      invalidatesTags: (_r, _e, { id }) => [{ type: "Share", id }],
    }),
    addShareUser: builder.mutation<
      ShareStatus,
      {
        id: number;
        username: string;
        password: string;
        expires_in_days: number | null;
      }
    >({
      query: ({ id, ...body }) => ({
        url: `knowledge/${id}/share/users`,
        method: "POST",
        body,
      }),
      invalidatesTags: (_r, _e, { id }) => [{ type: "Share", id }],
    }),
    removeShareUser: builder.mutation<ShareStatus, { id: number; uid: number }>({
      query: ({ id, uid }) => ({
        url: `knowledge/${id}/share/users/${uid}`,
        method: "DELETE",
      }),
      invalidatesTags: (_r, _e, { id }) => [{ type: "Share", id }],
    }),

    getPage: builder.query<PageContent, number>({
      query: (pid) => `pages/${pid}`,
      providesTags: (_r, _e, pid) => [{ type: "Page", id: pid }],
    }),

    getPageRendered: builder.query<
      string,
      { pageId: number; version?: number }
    >({
      query: ({ pageId, version }) => ({
        url: `pages/${pageId}/rendered`,
        params: version ? { version } : undefined,
        responseHandler: (r) => r.text(),
      }),
      providesTags: (_r, _e, arg) => [
        { type: "PageRendered", id: arg.pageId },
      ],
    }),

    listRevisions: builder.query<
      {
        page_id: number;
        current_version: number;
        revisions: {
          version: number;
          title: string;
          summary: string | null;
          created_at: string;
          line_count: number;
          is_current: boolean;
        }[];
      },
      number
    >({
      query: (pid) => `pages/${pid}/revisions`,
      providesTags: (_r, _e, pid) => [{ type: "Revisions", id: pid }],
    }),

    getPageRaw: builder.query<string, number | { pageId: number; version?: number }>({
      query: (arg) => {
        const pid = typeof arg === "number" ? arg : arg.pageId;
        const version = typeof arg === "number" ? undefined : arg.version;
        return {
          url: `pages/${pid}/raw`,
          params: version ? { version } : undefined,
          responseHandler: (r) => r.text(),
        };
      },
      providesTags: (_r, _e, arg) => {
        const pid = typeof arg === "number" ? arg : arg.pageId;
        return [{ type: "Page", id: pid }];
      },
    }),

    updatePage: builder.mutation<
      { id: number; knowledge_id: number; version: number; updated_at: string },
      { page_id: number; content?: string; title?: string; summary?: string; keywords?: string[] }
    >({
      query: ({ page_id, ...body }) => ({
        url: `pages/${page_id}`,
        method: "PATCH",
        body,
      }),
      invalidatesTags: (result, _e, arg) =>
        result
          ? [
              { type: "Page", id: arg.page_id },
              { type: "PageRendered", id: arg.page_id },
              { type: "Revisions", id: arg.page_id },
              { type: "Knowledge", id: result.knowledge_id },
              { type: "KnowledgeList", id: "LIST" },
              { type: "PromptLog", id: result.knowledge_id },
            ]
          : [],
    }),

    deletePage: builder.mutation<{ id: number; deleted: true }, { page_id: number; knowledge_id: number }>({
      query: ({ page_id }) => ({ url: `pages/${page_id}`, method: "DELETE" }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Page", id: arg.page_id },
        { type: "PageRendered", id: arg.page_id },
        { type: "Knowledge", id: arg.knowledge_id },
        { type: "KnowledgeList", id: "LIST" },
      ],
    }),

    setPageArchived: builder.mutation<
      { id: number; archived: boolean },
      { page_id: number; knowledge_id: number; archived: boolean }
    >({
      query: ({ page_id, archived }) => ({
        url: `pages/${page_id}/archive`,
        method: "PATCH",
        body: { archived },
      }),
      invalidatesTags: (_r, _e, arg) => [
        { type: "Page", id: arg.page_id },
        { type: "Knowledge", id: arg.knowledge_id },
        { type: "KnowledgeList", id: "LIST" },
        { type: "Page", id: "TITLES" },
      ],
    }),

    pruneRevisions: builder.mutation<
      { removed: number; kept_versions: number[] },
      number
    >({
      query: (pid) => ({ url: `pages/${pid}/revisions`, method: "DELETE" }),
      invalidatesTags: (_r, _e, pid) => [
        { type: "Page", id: pid },
        { type: "Revisions", id: pid },
      ],
    }),

    toggleTaskAtIndex: builder.mutation<
      { index: number; done: boolean; version: number; updated_at: string },
      { pageId: number; index: number }
    >({
      query: ({ pageId, index }) => ({
        url: `pages/${pageId}/tasks/${index}/toggle`,
        method: "POST",
      }),
      // Refresh page metadata (so currentVersion + the active version
      // pill move forward) and the revision pill list — but NOT
      // PageRendered. Refetching the rendered HTML would yank the
      // article DOM and scroll-jump on every checkbox click.
      invalidatesTags: (_r, _e, arg) => [
        { type: "Page", id: arg.pageId },
        { type: "Revisions", id: arg.pageId },
      ],
    }),

    resizeInlineImage: builder.mutation<
      { id: number; version: number; updated_at: string },
      {
        pageId: number;
        /** Inline markdown image — pass src + occurrence. */
        src?: string;
        occurrence?: number;
        /** html-embed `<img>` — pass block_id + index instead. */
        block_id?: number;
        index?: number;
        width?: number;
        height?: number;
      }
    >({
      query: ({ pageId, src, occurrence, block_id, index, width, height }) => ({
        url: `pages/${pageId}/image-size`,
        method: "POST",
        body: { src, occurrence, block_id, index, width, height },
      }),
      // Same pattern as toggleTask — bump Page + Revisions but NOT
      // PageRendered. The client already applied the new size to the
      // live <img> during the drag, so a render-refetch would just
      // scroll-jump for no visible difference.
      invalidatesTags: (_r, _e, arg) => [
        { type: "Page", id: arg.pageId },
        { type: "Revisions", id: arg.pageId },
      ],
    }),

    resizeBlock: builder.mutation<
      {
        block_id: number;
        page_id: number;
        knowledge_id: number;
        height: number | null;
        version: number;
      },
      { blockId: number; pageId: number; height: number | null }
    >({
      query: ({ blockId, height }) => ({
        url: `blocks/${blockId}/height`,
        method: "POST",
        body: { height },
      }),
      // Same reasoning as resizeInlineImage: the drag already applied the new
      // size on screen, so refetching PageRendered would only cost a
      // scroll-jump. Page + Revisions still move because the source changed.
      invalidatesTags: (_r, _e, arg) => [
        { type: "Page", id: arg.pageId },
        { type: "Revisions", id: arg.pageId },
      ],
    }),

    search: builder.query<
      SearchResponse,
      { q: string; limit?: number; projects?: string[]; includeArchived?: boolean }
    >({
      query: ({ q, limit = 20, projects, includeArchived }) => ({
        url: "search",
        params: {
          q,
          limit,
          ...(projects && projects.length > 0
            ? { projects: projects.join(",") }
            : {}),
          ...(includeArchived ? { include_archived: "1" } : {}),
        },
      }),
    }),

    /**
     * Reorder all pages inside a knowledge. `order` must be the full
     * permutation of existing page ids (new position = index + 1).
     * Powers the Sidebar drag-drop UI.
     */
    reorderPages: builder.mutation<
      { ok: true; order: number[] },
      { knowledge_id: number; order: number[] }
    >({
      query: ({ knowledge_id, order }) => ({
        url: `knowledge/${knowledge_id}/reorder`,
        method: "POST",
        body: { order },
      }),
      // Optimistic update — patch the cached getKnowledge response so the
      // sidebar reflects the new order immediately. Roll back on error.
      async onQueryStarted(
        { knowledge_id, order },
        { dispatch, queryFulfilled },
      ) {
        const patch = dispatch(
          portalApi.util.updateQueryData(
            "getKnowledge",
            knowledge_id,
            (draft) => {
              if (!draft?.pages) return;
              const byId = new Map(draft.pages.map((p) => [p.id, p]));
              const next: typeof draft.pages = [];
              order.forEach((id, idx) => {
                const p = byId.get(id);
                if (p) next.push({ ...p, position: idx + 1 });
              });
              draft.pages = next;
            },
          ),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
      invalidatesTags: (_r, _e, arg) => [
        { type: "Knowledge", id: arg.knowledge_id },
        { type: "ActivityLog", id: "LIST" },
      ],
    }),
    movePageToKnowledge: builder.mutation<
      {
        ok: true;
        from_knowledge_id: number;
        to_knowledge_id: number;
        position: number;
        order: number[];
      },
      {
        page_id: number;
        from_knowledge_id: number;
        to_knowledge_id: number;
        position?: number;
      }
    >({
      query: ({ page_id, to_knowledge_id, position }) => ({
        url: `pages/${page_id}/move`,
        method: "POST",
        body: {
          knowledge_id: to_knowledge_id,
          ...(position != null ? { position } : {}),
        },
      }),
      // Both knowledges change (pages list + updated_at), and the page→topic
      // title map shifts. Invalidate both topics, the title list, and activity.
      invalidatesTags: (_r, _e, arg) => [
        { type: "Knowledge", id: arg.from_knowledge_id },
        { type: "Knowledge", id: arg.to_knowledge_id },
        { type: "Page", id: "TITLES" },
        { type: "ActivityLog", id: "LIST" },
      ],
    }),
  }),
});

export const {
  useListKnowledgeQuery,
  useListPageTitlesQuery,
  useGetKnowledgeQuery,
  useDeleteKnowledgeMutation,
  useUpdateKnowledgeMutation,
  useGetPageQuery,
  useGetPageRenderedQuery,
  useGetPageRawQuery,
  useUpdatePageMutation,
  useDeletePageMutation,
  useSetPageArchivedMutation,
  usePruneRevisionsMutation,
  useSearchQuery,
  useLazySearchQuery,
  useListRevisionsQuery,
  useListProjectsQuery,
  useAddProjectMutation,
  useRemoveProjectMutation,
  useRenameProjectMutation,
  useSetProjectIconMutation,
  useSearchProjectIconsQuery,
  useAddKnowledgeMutation,
  useAddPageMutation,
  useGetPromptLogQuery,
  useGetActivityLogQuery,
  useGetProjectCalendarQuery,
  useListProjectTasksQuery,
  useListProjectModulesQuery,
  useListProjectMilestonesQuery,
  useAddMilestoneMutation,
  useUpdateMilestoneMutation,
  useDeleteMilestoneMutation,
  useListProjectNotesQuery,
  useListProjectFilesQuery,
  useGetProjectFileQuery,
  useUpdateProjectFileMutation,
  useDeleteProjectFileMutation,
  useGetProjectAppQuery,
  useUpdateProjectAppMutation,
  useDeleteProjectAppMutation,
  useAddFileFolderMutation,
  useUpdateFileFolderMutation,
  useDeleteFileFolderMutation,
  useGetNoteQuery,
  useAddNoteMutation,
  useUpdateNoteMutation,
  useToggleNoteItemMutation,
  useMoveNoteMutation,
  useDeleteNoteMutation,
  useAddModuleMutation,
  useUpdateModuleMutation,
  useSetBoardInstructionsMutation,
  useDeleteModuleMutation,
  useAddColumnMutation,
  useUpdateColumnMutation,
  useDeleteColumnMutation,
  useListProjectMembersQuery,
  useGetTaskQuery,
  useGetTaskRenderedQuery,
  useListTaskCommentsQuery,
  useAddTaskCommentMutation,
  useEditTaskCommentMutation,
  useDeleteTaskCommentMutation,
  useAddTaskMutation,
  useUpdateTaskMutation,
  useMoveTaskMutation,
  useDeleteTaskMutation,
  useGetAuthMeQuery,
  useLoginMutation,
  useLogoutMutation,
  useRegenerateMcpTokenMutation,
  useListAdminUsersQuery,
  useCreateAdminUserMutation,
  useUpdateAdminUserMutation,
  useDeleteAdminUserMutation,
  useRegenerateUserMcpTokenMutation,
  useListUserPermissionsQuery,
  useUpdateUserPermissionsMutation,
  useToggleTaskAtIndexMutation,
  useResizeInlineImageMutation,
  useResizeBlockMutation,
  useReorderPagesMutation,
  useMovePageToKnowledgeMutation,
  useGetShareStatusQuery,
  useEnableShareMutation,
  useRotateShareMutation,
  useDisableShareMutation,
  useSetShareProtectedMutation,
  useAddShareUserMutation,
  useRemoveShareUserMutation,
} = portalApi;
