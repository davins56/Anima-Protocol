// Menu bar model for the Codespace, VS Code style: File, Edit, View, Go, Run,
// Terminal, Help. Pure: takes the current state and a bag of action callbacks
// and returns plain data, so the menus can be tested without rendering.

export const SIDE_VIEWS = [
  { id: "explorer", label: "Explorer" },
  { id: "search", label: "Search" },
  { id: "scm", label: "Source Control" },
  { id: "run", label: "Run and Debug" },
];

export const PANEL_TABS = [
  { id: "problems", label: "Problems" },
  { id: "console", label: "Output" },
  { id: "terminal", label: "Terminal" },
];

const SEP = { separator: true };

export function buildMenus(state = {}, a = {}) {
  const {
    sideView = "explorer", sideOpen = true, panelOpen = true, panelTab = "console",
    previewOpen = true, agentOpen = false, busy = false, running = false,
    canUndo = false, canRepair = false, hasFile = false, fileCount = 0,
  } = state;
  const check = (on) => (on ? "✓" : "");
  return [
    {
      id: "file", label: "File",
      items: [
        { label: "New File…", onSelect: a.newFile },
        { label: "Upload Files…", onSelect: a.upload },
        { label: "Import Folder or Zip…", onSelect: a.importRepo },
        { label: "Pull from GitHub…", onSelect: a.pullRepo },
        SEP,
        { label: "Save Session Snapshot", onSelect: a.saveSession },
      ],
    },
    {
      id: "edit", label: "Edit",
      items: [
        { label: "Find in Files", onSelect: () => a.selectView?.("search") },
        SEP,
        { label: "Undo Companion's Last Task", onSelect: a.undoTask, disabled: !canUndo },
      ],
    },
    {
      id: "view", label: "View",
      items: [
        ...SIDE_VIEWS.map((v) => ({
          label: v.label, mark: check(sideOpen && sideView === v.id), onSelect: () => a.selectView?.(v.id),
        })),
        SEP,
        { label: "Side Bar", mark: check(sideOpen), onSelect: a.toggleSide },
        { label: "Panel", mark: check(panelOpen), onSelect: a.togglePanel },
        { label: "Preview", mark: check(previewOpen), onSelect: a.togglePreview },
        { label: "Companion Chat", mark: check(agentOpen), onSelect: a.toggleAgent },
        SEP,
        ...PANEL_TABS.map((t) => ({
          label: t.label, mark: check(panelOpen && panelTab === t.id), onSelect: () => a.showPanel?.(t.id),
        })),
      ],
    },
    {
      id: "go", label: "Go",
      items: [
        { label: "Next File", onSelect: () => a.stepFile?.(1), disabled: fileCount < 2 },
        { label: "Previous File", onSelect: () => a.stepFile?.(-1), disabled: fileCount < 2 },
      ],
    },
    {
      id: "run", label: "Run",
      items: [
        { label: "Run Active File", onSelect: a.run, disabled: busy || !hasFile },
        { label: "Repair Last Failed Run", onSelect: a.repair, disabled: !canRepair || running || busy },
        { label: "Debug and Troubleshoot", onSelect: a.troubleshoot, disabled: running || busy },
      ],
    },
    {
      id: "terminal", label: "Terminal",
      items: [
        { label: "New Terminal", onSelect: () => a.showPanel?.("terminal") },
        { label: "Clear Terminal", onSelect: a.clearTerminal },
      ],
    },
    {
      id: "help", label: "Help",
      items: [
        { label: "Terminal Commands", onSelect: a.terminalHelp },
      ],
    },
  ];
}
