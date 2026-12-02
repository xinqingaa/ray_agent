"""双语底座与实际工具菜单的组合。"""
import pytest

from app.domain.models.capability import Capability, CapabilityStatus
from app.domain.services.prompts.en.system import build_system_prompt as build_en
from app.domain.services.prompts.system import RuntimeEnvironment, build_system_prompt
from app.domain.services.run_budget import BudgetPhase


@pytest.mark.parametrize(("build", "summary", "limit"), [
    (build_system_prompt, "本轮可用：对话。", 700),
    (build_en, "Available this turn: conversation.", 1750),
])
def test_plain_foundation_omits_unused_rules(build, summary, limit):
    env = RuntimeEnvironment(capabilities={capability: CapabilityStatus.available(capability) for capability in Capability})
    prompt = build(env)
    assert len(prompt) < limit and summary in prompt
    for term in ("<agent_loop>", "<file_rules>", "<planning_rules>", "<image_input_rules>", "finalize_artifact",
                 "deliver_files", "search_web", "preset-interview", "12356"):
        assert term not in prompt


@pytest.mark.parametrize("build", [build_system_prompt, build_en])
def test_document_only_dialogue_includes_selected_sections(build):
    env = RuntimeEnvironment(workdir="/tmp/session", uploads="/tmp/uploads", scratch="/tmp/scratch",
                             workspace_problem="文件夹已移动")
    prompt = build(env, profile="dialogue", exposed_tools={"read_document"}, include_image_rules=True,
                   preset_instruction="场景正文")
    assert prompt.count("<file_rules>") == prompt.count("</file_rules>") == 1
    assert prompt.count("<active_preset>") == prompt.count("<image_input_rules>") == 1
    for term in ("read_document", "/tmp/session", "/tmp/uploads", "/tmp/scratch", "文件夹已移动", "场景正文"):
        assert term in prompt
    for term in ("<shell_rules>", "<browser_rules>", "write_file", "deliver_files"):
        assert term not in prompt


@pytest.mark.parametrize("build", [build_system_prompt, build_en])
def test_tool_rules_are_ordered_and_use_actual_budget_phase(build):
    names = {"read_file", "write_file", "shell_execute", "shell_wait_process", "browser_view",
             "browser_set_viewport", "browser_screenshot", "update_plan", "web_fetch", "register_preview",
             "deliver_files", "finalize_artifact"}
    for phase in (BudgetPhase.NORMAL, BudgetPhase.REMIND):
        assert "finalize_artifact" not in build(exposed_tools=names, budget_phase=phase)
    prompt = build(profile="interactive", exposed_tools=names, budget_phase=BudgetPhase.FINALIZE)
    sections = ["file", "shell", "browser", "planning", "search", "preview", "delivery", "finalization"]
    positions = [prompt.index(f"<{label}_rules>") for label in sections]
    assert positions == sorted(positions)
    assert "visual_input=true" in prompt and "deliver=false" in prompt
    assert "finalize_artifact" not in build(budget_phase=BudgetPhase.FINALIZE)


@pytest.mark.parametrize("build", [build_system_prompt, build_en])
def test_only_relevant_limits_and_discovery_are_announced(build):
    prompt = build(has_mcp=True, has_a2a=True, relevant_capability_limits=[("run a command", "fixture reason")])
    assert "fixture reason" in prompt
    assert "discover_mcp_tools" not in prompt and "get_remote_agent_cards" not in prompt
    assert "discover_mcp_tools" in build(exposed_tools={"discover_mcp_tools"})
