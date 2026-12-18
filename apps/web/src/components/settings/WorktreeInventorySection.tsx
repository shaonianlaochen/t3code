import { useGT } from "gt-react";
import { useState } from "react";
import { WorktreeInventoryButton } from "../WorktreeInventory";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsSection } from "./settingsLayout";

export function WorktreeInventorySection() {
  const gt = useGT();
  const { scope, groups, connectedEnvironments } = useSettingsScope();
  const [selection, setSelection] = useState<string | null>(null);
  const members =
    scope.kind === "project" || scope.kind === "checkout"
      ? scope.members
      : (groups?.flatMap((group) => group.memberProjects) ?? []);
  const available = members.filter((member) =>
    connectedEnvironments.some(
      (env) =>
        env.environmentId === member.environmentId &&
        env.serverConfig?.environment.capabilities.worktreeInventory,
    ),
  );
  const project =
    available.find((member) => member.physicalProjectKey === selection) ?? available[0];
  if (!project) return null;
  const items = available.map((member) => ({
    value: member.physicalProjectKey,
    label: [member.environmentLabel, member.title, member.workspaceRoot]
      .filter(Boolean)
      .join(" · "),
  }));
  return (
    <SettingsSection id="worktree-inventory" title={gt("Worktree usage")}>
      <div className="flex flex-wrap items-center gap-2 py-2">
        <div className="min-w-0 flex-1">
          <Select items={items} value={project.physicalProjectKey} onValueChange={setSelection}>
            <SelectTrigger aria-label={gt("Project")}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <WorktreeInventoryButton key={project.physicalProjectKey} project={project} />
      </div>
    </SettingsSection>
  );
}
