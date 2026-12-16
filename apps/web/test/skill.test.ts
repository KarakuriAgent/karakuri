import { describe, expect, it } from "vitest";
import { folderFiles, newSkill, skillName, validSkillName } from "../src/lib/skill";
import { skillOf } from "../src/chat/toolCalls";

describe("skill form", () => {
  it("makes paths relative to the chosen folder and drops what is never needed", () => {
    const f = (webkitRelativePath: string) => ({ webkitRelativePath });
    const r = folderFiles(["My Skill/SKILL.md", "My Skill/scripts/a.py", "My Skill/.git/HEAD", "My Skill/scripts/__pycache__/a.pyc", "My Skill/.DS_Store"].map(f));
    expect(r.folder).toBe("My Skill");
    expect(r.files.map((x) => x.path)).toEqual(["SKILL.md", "scripts/a.py"]);
    expect(skillName(r.folder)).toBe("my-skill");
    expect([validSkillName("a-1"), validSkillName("-a"), validSkillName("A"), validSkillName("")]).toEqual([true, false, false, false]);
  });

  it("writes a header that special characters cannot break", () => {
    expect(newSkill("a", ' 週報: "まとめ" # x ', "1. 書く\n")).toBe('---\nname: "a"\ndescription: "週報: \\"まとめ\\" # x"\n---\n\n1. 書く\n');
  });

  it("shows which skill is read", () => {
    expect(skillOf("read_skill", { file: "references/a.md", name: "pdf" })).toBe("pdf / references/a.md");
    expect(skillOf("run_command", { name: "pdf" })).toBeUndefined();
  });
});
