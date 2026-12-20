import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ArrowDownIcon, ChevronDownIcon, PinIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import { memo, useState, useTransition } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useEnvironmentQuery } from "../../state/query";
import { useVcsPullAction } from "../../state/sourceControlActions";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { useUiStateStore } from "../../uiStateStore";
import { toBranchActionErrorMessage } from "../BranchToolbar.logic";
import {
  resolveSidebarFolderDot,
  resolveThreadLastVisitedAt,
  useSidebarRowSubscriptionLease,
} from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";

const PROJECT_DRAG_TYPE = "application/x-t3-project-folder";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

function folderSection(group: SidebarProjectSnapshot) {
  return group.archived ? "archived" : group.pinned ? "pinned" : "open";
}

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

// The trailing slot widens under the hover actions so they never cover the name.
const ACTION_RESERVE_CLASS_NAME = [
  "group-hover/project-folder:min-w-4 group-has-[[data-project-folder-actions]:focus-within]/project-folder:min-w-4 pointer-coarse:min-w-4",
  "group-hover/project-folder:min-w-10 group-has-[[data-project-folder-actions]:focus-within]/project-folder:min-w-10 pointer-coarse:min-w-10",
  "group-hover/project-folder:min-w-16 group-has-[[data-project-folder-actions]:focus-within]/project-folder:min-w-16 pointer-coarse:min-w-16",
] as const;

/** Summarizes the threads a closed tree row is hiding. */
export function SidebarFolderStatusDot(props: { threads: readonly EnvironmentThreadShell[] }) {
  const m = useMessages();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = resolveSidebarFolderDot(
    props.threads.map((thread) => ({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      ),
    })),
  );
  if (dot === null) return null;
  return (
    <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
      <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
    </span>
  );
}

/** Pull is only offered when it can fast-forward; a diverged branch needs a person. */
function ProjectPullButton(props: {
  environmentId: SidebarProjectSnapshot["environmentId"];
  cwd: string;
  branch: string;
  aheadCount: number;
  behindCount: number;
  hasWorkingTreeChanges: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const pull = useVcsPullAction({ environmentId: props.environmentId, cwd: props.cwd });
  const { aheadCount, behindCount, branch } = props;
  const diverged = aheadCount > 0 && behindCount > 0;
  const runPull = async () => {
    const result = await pull.run();
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not update ${{ branch }}`,
        description: toBranchActionErrorMessage(squashAtomCommandFailure(result), m),
      }),
    );
  };
  const hint = diverged
    ? gt`${{ branch }} has diverged: ${{ aheadCount }} local and ${{ behindCount }} remote commits. Rebase or merge it in a thread.`
    : props.hasWorkingTreeChanges
      ? gt`${plural(
          { count: behindCount },
          {
            one: part`Pull ${{ count: behindCount }} new commit into ${{ branch }}. Uncommitted changes are kept unless they conflict.`,
            other: part`Pull ${{ count: behindCount }} new commits into ${{ branch }}. Uncommitted changes are kept unless they conflict.`,
          },
        )}`
      : gt`${plural(
          { count: behindCount },
          {
            one: part`Pull ${{ count: behindCount }} new commit into ${{ branch }}`,
            other: part`Pull ${{ count: behindCount }} new commits into ${{ branch }}`,
          },
        )}`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={hint}
          disabled={diverged || pull.isPending || !pull.isAllowed}
          onClick={() => void runPull()}
        />
      }
      label={hint}
    >
      {pull.isPending ? <Spinner size="xs" /> : <ArrowDownIcon aria-hidden />}
    </SharedTooltipTrigger>
  );
}

/**
 * The root of a project's tree in the boring sidebar, standing for its main checkout: the
 * project name, the checkout's live branch, and whether that branch has updates waiting. A
 * trailing count shows only while closed, and a status dot whenever hidden threads need you.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onDragProject: ((key: string | null) => void) | undefined;
  draggedProject: SidebarProjectSnapshot | undefined;
  onDropProject: (group: SidebarProjectSnapshot) => void;
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const { group, collapsed, hiddenThreads } = props;
  const [dragOver, setDragOver] = useState(false);
  const [cutOffName, setCutOffName] = useState<string | null>(null);
  const canDrop =
    props.onDragProject &&
    props.draggedProject &&
    props.draggedProject !== group &&
    folderSection(props.draggedProject) === folderSection(group);
  if (dragOver && !canDrop) setDragOver(false);
  const rowId = sidebarFolderRowId(group.projectKey);
  const hasCount = collapsed && hiddenThreads.length > 0;
  const { leaseLiveStatus, rowRef } = useSidebarRowSubscriptionLease(false);
  const statusQuery = useEnvironmentQuery(
    leaseLiveStatus
      ? vcsEnvironment.status({
          environmentId: group.environmentId,
          input: { cwd: group.workspaceRoot },
        })
      : null,
  );
  const status = statusQuery.data?.isRepo ? statusQuery.data : null;
  const refreshStatus = useAtomCommand(vcsEnvironment.refreshStatus, { reportFailure: false });
  const [isRefreshing, startRefreshing] = useTransition();
  const checkForUpdates = () => {
    startRefreshing(async () => {
      await refreshStatus({
        environmentId: group.environmentId,
        input: { cwd: group.workspaceRoot },
      });
    });
  };
  const branch = status?.refName ?? null;
  const aheadCount = status?.aheadCount ?? 0;
  const behindCount = status?.hasUpstream ? status.behindCount : 0;
  const canPull = branch !== null && behindCount > 0;
  const canCheckForUpdates = status?.hasPrimaryRemote === true;
  const actionCount = 1 + (canPull ? 1 : 0) + (canCheckForUpdates ? 1 : 0);
  return (
    <li
      ref={rowRef}
      data-testid="sidebar-project-folder"
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        data-project-folder={group.projectKey}
        aria-expanded={!collapsed}
        draggable={!!props.onDragProject}
        onDragStart={(event) => {
          event.dataTransfer.setData(PROJECT_DRAG_TYPE, "");
          event.dataTransfer.effectAllowed = "move";
          props.onDragProject?.(group.projectKey);
        }}
        onDragEnd={() => props.onDragProject?.(null)}
        onDragOver={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragOver(true);
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          setDragOver(false);
        }}
        onDrop={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          setDragOver(false);
          props.onDropProject(group);
        }}
        data-thread-move-over={dragOver ? "" : undefined}
        onClick={() => props.onToggle(group)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className="flex h-8 w-full cursor-pointer [&[draggable=true]]:cursor-grab items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-thread-move-over:bg-sidebar-row-hover data-thread-move-over:ring-1 data-thread-move-over:ring-inset data-thread-move-over:ring-primary/70"
      >
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="pointer-events-none size-4 shrink-0"
        />
        <SharedTooltipTrigger
          render={
            <span
              ref={(name) => {
                if (name === null) return;
                return observeResize(name, () =>
                  setCutOffName(name.scrollWidth > name.clientWidth ? group.displayName : null),
                );
              }}
              className={cn(
                "min-w-0 truncate text-sm font-medium text-sidebar-foreground/90",
                // Beside a branch the name keeps its own width and the branch gives way first.
                branch === null ? "flex-1" : "shrink",
              )}
              dir={textDirection(group.displayName)}
            />
          }
          label={group.displayName}
          align="start"
          disabled={cutOffName !== group.displayName}
        >
          {group.displayName}
        </SharedTooltipTrigger>
        {branch === null ? null : (
          <span
            data-testid="sidebar-project-branch"
            className="-ml-1.5 min-w-0 flex-1 truncate text-sm text-sidebar-muted-foreground"
          >
            - {branch}
          </span>
        )}
        {group.pinned ? (
          <PinIcon
            aria-label={gt`Pinned`}
            role="img"
            className="size-3 shrink-0 text-sidebar-muted-foreground"
          />
        ) : null}
        {aheadCount > 0 ? (
          <SharedTooltipTrigger
            render={
              <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground" />
            }
            label={gt`${plural(
              { count: aheadCount },
              {
                one: part`${{ count: aheadCount }} local commit not pushed yet`,
                other: part`${{ count: aheadCount }} local commits not pushed yet`,
              },
            )}`}
          >
            ↑{aheadCount}
          </SharedTooltipTrigger>
        ) : null}
        {behindCount > 0 ? (
          <SharedTooltipTrigger
            render={<span className="shrink-0 text-xs tabular-nums text-warning" />}
            label={gt`${plural(
              { count: behindCount },
              {
                one: part`${{ count: behindCount }} new commit waiting on the remote`,
                other: part`${{ count: behindCount }} new commits waiting on the remote`,
              },
            )}`}
          >
            ↓{behindCount}
          </SharedTooltipTrigger>
        ) : null}
        {hiddenThreads.length > 0 ? <SidebarFolderStatusDot threads={hiddenThreads} /> : null}
        {/* Widens to the new-thread button while it shows; empty, it also gives back its flex gap. */}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end",
            ACTION_RESERVE_CLASS_NAME[actionCount - 1],
            !hasCount &&
              "-ml-2.5 group-hover/project-folder:ml-0 group-has-[[data-project-folder-actions]:focus-within]/project-folder:ml-0 pointer-coarse:ml-0",
          )}
        >
          {hasCount ? (
            <span className="text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-folder:invisible group-has-[[data-project-folder-actions]:focus-within]/project-folder:invisible pointer-coarse:invisible">
              {hiddenThreads.length}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {/* Sits over the count, which hides on hover or focus, and left of the chevron. */}
      <span
        data-project-folder-actions=""
        className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100"
      >
        {canPull ? (
          <ProjectPullButton
            environmentId={group.environmentId}
            cwd={group.workspaceRoot}
            branch={branch}
            aheadCount={aheadCount}
            behindCount={behindCount}
            hasWorkingTreeChanges={status?.hasWorkingTreeChanges === true}
          />
        ) : null}
        {canCheckForUpdates ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Check ${{ project: group.displayName }} for updates`}
                disabled={isRefreshing}
                onClick={checkForUpdates}
              />
            }
            label={gt`Check for updates`}
          >
            {isRefreshing ? <Spinner size="xs" /> : <RefreshCwIcon aria-hidden />}
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`New thread in ${{ project: group.displayName }}`}
              onClick={() => props.onNewThread(group)}
            />
          }
          label={
            <>
              <T>
                New thread in <Var>{group.displayName}</Var>
              </T>
            </>
          }
        >
          <PlusIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
});
