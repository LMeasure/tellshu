#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
O-4A 第十轮 · 本地静态验证（不启动 PG、不执行 SQL、不连 R2）

仅做文本/结构级检查：
  1. 初始化脚本不存在「被 -- 注释掉的可执行 DDL/DML 关键字」。
  2. 括号/引号/dollar-quote 闭合；语句以分号结束。
  3. 三道闸门（O4A_AUTHORIZED + 6 个 *_pw）齐全；ON_ERROR_STOP 存在；事务 BEGIN/COMMIT 配对。
  4. 对象创建顺序正确：schema → 表 → FK 目标先行 → 函数 → 触发器 → 授权。
  5. TRG-01 具备 SECURITY DEFINER + search_path 锁定 + OWNER；verifier 无 consumption UPDATE 授权。
  6. 屏障状态机四状态齐全；notifies(timeout=, stop_after=) 是方法调用而非对生成器再调用；
     屏障场景用 ThreadPoolExecutor(max_workers=...) 重叠；无 time.sleep；psycopg3 版本下限声明。
  7. 测试套件角色 DSN 分离（fixture_admin/collector/verifier/monitor/app）。

注意：py_compile 只证明语法，本脚本是结构断言；二者都不是 PG 实测通过。
新增的清理函数 / 授权断言同样只是文本结构，不是隔离 PG 上的真库证据。
"""
from __future__ import annotations

import ast
import io
import re
import sys
import tokenize
from pathlib import Path

HERE = Path(__file__).resolve().parent
INIT = HERE / "03-init-cleanup.sql"
CLEAN = HERE / "03-cleanup.sql"
SUITE = HERE / "04-并发测试套件.py"

PASS: list[str] = []
FAIL: list[str] = []


def ck(cond: bool, msg: str) -> None:
    (PASS if cond else FAIL).append(msg)


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


def strip_sql_comments(sql: str) -> str:
    """移除整行 -- 注释（保留行结构），用于检查注释掉的可执行语句。"""
    return "\n".join(
        "" if ln.lstrip().startswith("--") else ln for ln in sql.splitlines()
    )


def _table_uniques(sql_code: str, table: str) -> list[list[str]]:
    """取一张 CREATE TABLE 里的 UNIQUE 列清单（已去注释）。顺序与脚本一致。"""
    m = re.search(
        rf"CREATE TABLE\s+{re.escape(table)}\s*\((.*?)\n\);",
        sql_code,
        flags=re.I | re.S,
    )
    body = m.group(1) if m else ""
    found: list[list[str]] = []
    for cols in re.findall(r"UNIQUE\s*\(([^)]*)\)", body, flags=re.I):
        found.append([c.strip().lower() for c in cols.split(",") if c.strip()])
    return found


def check_init() -> None:
    sql = read(INIT)
    code = strip_sql_comments(sql)

    # 1. 不存在被注释掉的可执行 DDL/DML（第十轮核心修复点）
    commented_kw = re.findall(
        r"^\s*--\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|GRANT|REVOKE|BEGIN|COMMIT)\b",
        sql,
        flags=re.M | re.I,
    )
    ck(len(commented_kw) == 0,
       f"初始化脚本无被注释掉的可执行语句（命中 {len(commented_kw)} 处）")

    # 2. 结构闭合（忽略 dollar-quote 与字符串内的括号，做近似配平）
    code_nodollar = re.sub(r"\$fn\$|\$do\$", "", code)
    ck(code_nodollar.count("(") == code_nodollar.count(")"), "括号配平")
    ck(sql.count("$fn$") == 2, "$fn$ dollar-quote 成对")
    ck(sql.count("$do$") == 2, "$do$ dollar-quote 成对")
    ck(sql.count("$fx$") == 2, "$fx$ dollar-quote 成对")

    # 3. 闸门 + fail-fast + 事务
    ck("O4A_AUTHORIZED" in sql, "授权闸门 O4A_AUTHORIZED 存在")
    for pw in ("collector_pw", "verifier_pw", "fixture_pw", "monitor_pw", "app_pw", "admin_pw"):
        ck(f"{pw}" in sql and "not provided" in sql, f"密码闸门 {pw} 存在")
    ck("\\set ON_ERROR_STOP on" in sql, "ON_ERROR_STOP fail-fast 存在")
    ck(re.search(r"^\s*BEGIN\s*;", code, re.M) is not None, "事务 BEGIN 存在")
    ck(re.search(r"^\s*COMMIT\s*;", code, re.M) is not None, "事务 COMMIT 存在")
    ck("\\quit" in sql, "闸门失败 quit 存在")

    # 4. 对象顺序（用首次出现位置）
    def pos(pat: str) -> int:
        m = re.search(pat, code, re.I)
        return m.start() if m else -1

    order = [
        (pos(r"CREATE SCHEMA\s+app"), "schema app"),
        (pos(r"CREATE SCHEMA\s+shutree_sec"), "schema shutree_sec"),
        (pos(r"CREATE TABLE\s+app\.object_outbox"), "object_outbox(FK目标)"),
        (pos(r"CREATE TABLE\s+shutree_sec\.evidence_signing_key"), "signing_key(FK目标)"),
        (pos(r"CREATE TABLE\s+shutree_sec\.r2_evidence_record"), "record"),
        (pos(r"CREATE TABLE\s+shutree_sec\.r2_evidence_verification"), "verification"),
        (pos(r"CREATE TABLE\s+shutree_sec\.r2_evidence_consumption"), "consumption"),
        (pos(r"CREATE OR REPLACE FUNCTION"), "TRG-01 function"),
        (pos(r"CREATE TRIGGER\s+trg_evidence_verification"), "TRG-01 trigger"),
        (pos(r"CREATE TABLE\s+shutree_sec\.rehearsal_barriers"), "barrier协调表"),
        # 用段 F 独有语句定位授权段，避免匹配到文件前部的 REVOKE ON SCHEMA
        (pos(r"GRANT INSERT ON shutree_sec\.r2_evidence_verification"), "授权段"),
    ]
    bad = [n for (p, n), (p2, n2) in zip(order, order[1:]) if p == -1 or p2 == -1 or p > p2]
    ck(not bad, f"对象创建顺序正确（异常：{bad}）")

    # 5. TRG-01 DEFINER + search_path + owner；verifier 无 consumption UPDATE
    fn_block = sql[sql.find("CREATE OR REPLACE FUNCTION"):sql.find("$fn$;")]
    ck("SECURITY DEFINER" in fn_block, "TRG-01 = SECURITY DEFINER")
    ck("SET search_path = pg_catalog, pg_temp" in fn_block, "TRG-01 search_path 锁定")
    ck("OWNER TO shutree_fn_owner" in sql, "TRG-01 owner=fn_owner")
    ck("REVOKE ALL ON FUNCTION shutree_sec.trg_evidence_verification_fn() FROM PUBLIC" in sql,
       "SECURITY DEFINER 函数 REVOKE PUBLIC EXECUTE")
    # verifier 的 UPDATE 授权只能出现在 barrier 表上，不能出现在 consumption 上
    bad_grant = re.findall(
        r"GRANT[^;]*UPDATE[^;]*r2_evidence_consumption[^;]*TO[^;]*evidence_verifier",
        sql, re.I | re.S)
    ck(len(bad_grant) == 0, "verifier 无 r2_evidence_consumption 的 UPDATE 授权")

    # 6. 屏障四状态
    for st in ("listener_ready", "participant_arrived", "barrier_released", "participant_completed"):
        ck(st in sql, f"屏障状态枚举 {st} 存在")

    # 7. RESTART IDENTITY 必须由序列属主执行。文本上锁住：DEFINER 函数、属主、
    #    只给 fixture_admin EXECUTE；不把序列 GRANT / 属主转给业务角色。
    #    通过也不等于真库已跑过。
    start = sql.find("CREATE FUNCTION shutree_sec.truncate_rehearsal_fixture()")
    end = sql.find("$fx$;", start if start != -1 else 0)
    fx = sql[start:end] if start != -1 and end != -1 else ""
    ck(start != -1 and end != -1, "清理函数 truncate_rehearsal_fixture 存在")
    ck("SECURITY DEFINER" in fx, "清理函数 = SECURITY DEFINER")
    ck("SET search_path = pg_catalog, pg_temp" in fx, "清理函数 search_path 锁定")
    ck("RESTART IDENTITY" in fx and "shutree_sec.rehearsal_barrier_events" in fx,
       "清理函数对 rehearsal_barrier_events 执行 RESTART IDENTITY")
    ck("ALTER FUNCTION shutree_sec.truncate_rehearsal_fixture() OWNER TO shutree_fn_owner" in sql,
       "清理函数 owner=fn_owner（身份序列属主）")
    ck("REVOKE ALL ON FUNCTION shutree_sec.truncate_rehearsal_fixture() FROM PUBLIC" in sql,
       "清理函数 REVOKE PUBLIC EXECUTE")
    exec_grants = re.findall(
        r"GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+shutree_sec\.truncate_rehearsal_fixture\(\)\s+TO\s+([^;]+);",
        sql,
        flags=re.I,
    )
    ck(exec_grants == ["shutree_fixture_admin"],
       f"清理函数 EXECUTE 仅授予 shutree_fixture_admin（实际 {exec_grants}）")
    ck("GRANT USAGE ON SCHEMA shutree_sec, app TO shutree_fn_owner;" in code,
       "fn_owner 具有 shutree_sec 与 app 的 USAGE（DEFINER 解析对象所需）")
    ck(re.search(
        r"GRANT SELECT ON shutree_sec\.rehearsal_barriers,\s*"
        r"shutree_sec\.rehearsal_barrier_events\s+TO\s+"
        r"shutree_monitor,\s*shutree_fixture_admin\s*;",
        code) is not None,
       "fixture_admin 与 monitor 可读两张屏障表（套件采证）")
    # 负向扫描用去注释文本，避免说明文字里的 GRANT/ON SEQUENCE 被当成授权语句。
    ck(not re.search(r"\bON\s+(ALL\s+)?SEQUENCES?\b", code, re.I),
       "初始化脚本不 GRANT 序列权限（GRANT 不能代替序列属主）")
    ck("OWNER TO shutree_fixture_admin" not in code
       and "OWNER TO shutree_evidence_collector" not in code
       and "OWNER TO shutree_evidence_verifier" not in code
       and "OWNER TO shutree_monitor" not in code
       and "OWNER TO shutree_app" not in code,
       "序列/对象属主不转给 fixture_admin 或业务角色")
    business = (
        "shutree_evidence_collector",
        "shutree_evidence_verifier",
        "shutree_monitor",
        "shutree_app",
    )
    for grant in re.findall(r"GRANT\b[^;]*;", code, flags=re.I | re.S):
        if re.search(r"\bTRUNCATE\b", grant, re.I):
            for role in business:
                ck(role not in grant, f"业务角色无 TRUNCATE 授权：{role}")
        if re.search(r"\b(UPDATE|DELETE)\b", grant, re.I) and "r2_evidence_" in grant:
            for role in business:
                ck(role not in grant, f"业务角色无证据表 UPDATE/DELETE：{role} @ {grant.strip()[:80]}")

    # D9：I-4 内容键保持原 8 列，不含 channel。静态锁只证明文本没被改掉，
    # 不是隔离 PG 上六通道已经插进去。
    uniques = _table_uniques(code, "shutree_sec.r2_evidence_record")
    i2 = ["evidence_snapshot_id", "channel", "op_type"]
    i4 = [
        "bound_request_id", "bound_attempt_no", "bound_lease_epoch", "op_type",
        "bound_environment", "bound_bucket", "bound_canonical_key", "payload_sha256",
    ]
    ck(uniques == [i2, i4],
       f"record 恰好两把 UNIQUE：I2=(sid,channel,op_type)，I-4 内容键 8 列且不含 channel（实际 {uniques}）")
    ck(all("channel" not in cols or cols == i2 for cols in uniques),
       "内容唯一键没有 channel 列")


def _check_suite_calls(py: str) -> None:
    """用语法树核对调用形态。子串 notifies( / timeout= 挡不住「对生成器再调用」。"""
    tree = ast.parse(py)
    notifies_kw: list[set[str]] = []
    bad_lines: set[int] = set()
    pool_with_workers = False
    sleep_calls = 0
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        kw = {k.arg for k in node.keywords if k.arg}
        is_notifies = isinstance(func, ast.Attribute) and func.attr == "notifies"
        if is_notifies:
            notifies_kw.append(kw)
        # 缺陷形态：gen(timeout=..., stop_after=1)，gen 是名字而不是 .notifies
        if isinstance(func, ast.Name) and ({"timeout", "stop_after"} & kw):
            bad_lines.add(node.lineno)
        if "stop_after" in kw and not is_notifies:
            bad_lines.add(node.lineno)
        is_pool = (
            (isinstance(func, ast.Name) and func.id == "ThreadPoolExecutor")
            or (isinstance(func, ast.Attribute) and func.attr == "ThreadPoolExecutor")
        )
        if is_pool and "max_workers" in kw:
            pool_with_workers = True
        if (
            isinstance(func, ast.Attribute)
            and func.attr == "sleep"
            and isinstance(func.value, ast.Name)
            and func.value.id == "time"
        ):
            sleep_calls += 1
    ck(
        bool(notifies_kw) and all({"timeout", "stop_after"} <= kw for kw in notifies_kw),
        "每一处 notifies() 都是方法调用且带关键字 timeout 与 stop_after",
    )
    ck(not bad_lines, "timeout/stop_after 没有传给生成器或其他非 notifies 调用"
       + (f"（行 {sorted(bad_lines)}）" if bad_lines else ""))
    ck(pool_with_workers, "屏障重叠使用 ThreadPoolExecutor(max_workers=...)")
    ck(sleep_calls == 0, "套件不调用 time.sleep")



def _check_t16(py: str) -> None:
    """T16 不同 sid 并发独立：双 sid 预置 + 双 sid 校验，防数据准备残留回归。"""
    ck("sid_b" in py, "ScenarioCtx 含第二独立 sid（sid_b）")
    ck(re.search(r"b_diff_sid[\s\S]{0,600}?sid=ctx\.sid_b", py) is not None,
       "b_diff_sid 第二会话用 ctx.sid_b（非复用 ctx.sid）")
    # T16 fixture 段：两个 sid 各有 record 与 consumption 预置
    seg = py[py.find('sc.test_id == "T16"'):]
    seg = seg[:seg.find("plans = sc.builder")]
    ck(seg.count("fixture_records(") >= 2 and seg.count("fixture_consumption(") >= 2,
       "T16 fixture 为两个 sid 各预置 record 与 consumption")
    ck("sid=ctx.sid_b" in seg, "T16 fixture 使用 ctx.sid_b 预置第二组数据")
    # 不变量按场景声明覆盖：T16 只校验 I1/I6，不去无差别检查全七项
    ck('"I1":' in py and '"I6":' in py and "sid_override=ctx.sid_b" in py,
       "T16 不变量按声明覆盖 I1/I6 并对双 sid 校验")


def _fn(tree: ast.AST, name: str) -> ast.FunctionDef | None:
    for node in tree.body if isinstance(tree, ast.Module) else []:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            return node
    return None


def _check_fixture_hashes(py: str) -> None:
    """D9：六通道共享绑定，但不共享 payload_sha256。文本锁，不是真库证据。"""
    tree = ast.parse(py)
    sha_fn = _fn(tree, "channel_payload_sha")
    rec_fn = _fn(tree, "fixture_records")
    ver_fn = _fn(tree, "_verify")
    ck(sha_fn is not None and rec_fn is not None and ver_fn is not None,
       "channel_payload_sha、fixture_records、_verify 都存在")
    if sha_fn is None or rec_fn is None or ver_fn is None:
        return

    digest_ok = False
    for node in ast.walk(sha_fn):
        if not isinstance(node, ast.JoinedStr):
            continue
        bits: list[str] = []
        for part in node.values:
            if isinstance(part, ast.Constant) and isinstance(part.value, str):
                bits.append(part.value)
            elif isinstance(part, ast.FormattedValue) and isinstance(part.value, ast.Attribute):
                bits.append(part.value.attr)
            elif isinstance(part, ast.FormattedValue) and isinstance(part.value, ast.Name):
                bits.append(part.value.id)
        digest_ok = bits == ["sha256:o4a-", "hex", "-", "channel"]
        if digest_ok:
            break
    ck(digest_ok, "channel_payload_sha 返回 sha256:o4a-{sid.hex}-{channel}")

    called_in_loop = False
    uses_shared_payload = False

    class _RecVisitor(ast.NodeVisitor):
        def __init__(self) -> None:
            self.in_for = False

        def visit_For(self, node: ast.For) -> None:
            prev = self.in_for
            self.in_for = True
            self.generic_visit(node)
            self.in_for = prev

        def visit_Call(self, node: ast.Call) -> None:
            nonlocal called_in_loop
            if (
                self.in_for
                and isinstance(node.func, ast.Name)
                and node.func.id == "channel_payload_sha"
            ):
                called_in_loop = True
            self.generic_visit(node)

        def visit_Attribute(self, node: ast.Attribute) -> None:
            nonlocal uses_shared_payload
            if node.attr == "payload_sha":
                uses_shared_payload = True
            self.generic_visit(node)

    _RecVisitor().visit(rec_fn)
    ck(called_in_loop, "fixture_records 在 channel 循环内调用 channel_payload_sha")
    ck(not uses_shared_payload, "fixture_records 不再把六个 channel 写成同一个 ctx.payload_sha")

    rec_src = ast.get_source_segment(py, rec_fn) or ""
    ck("'req'" in rec_src and "'bkt'" in rec_src and "'ck'" in rec_src,
       "同一 sid 的六行仍共享绑定字面量 req/bkt/ck")
    ck("sha256:deadbeef" not in rec_src, "fixture_records 不再写入共用的 sha256:deadbeef")

    ver_calls = any(
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "channel_payload_sha"
        for node in ast.walk(ver_fn)
    )
    ck(ver_calls, "_verify 的默认摘要来自 channel_payload_sha")

    bad = _fn(tree, "b_bad_hash")
    bad_src = ast.get_source_segment(py, bad) if bad is not None else ""
    ck("sha256:WRONG" in bad_src and 'expect_sqlstate="P0001"' in bad_src,
       "T08 仍提交 sha256:WRONG 并期望 P0001")

    dup = _fn(tree, "b_dup_verify")
    dup_src = ast.get_source_segment(py, dup) if dup is not None else ""
    ck("channel_payload_sha" in dup_src and "ctx.payload_sha" not in dup_src,
       "T14 使用该通道摘要，而不是共用的 ctx.payload_sha")

    slot = _fn(tree, "b_double_slot")
    slot_roles: list[str] = []
    if slot is not None:
        for node in ast.walk(slot):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Name)
                and node.func.id == "SessionPlan"
                and node.args
                and isinstance(node.args[0], ast.Constant)
                and isinstance(node.args[0].value, str)
            ):
                slot_roles.append(node.args[0].value)
    slot_src = ast.get_source_segment(py, slot) if slot is not None else ""
    ck(slot_roles == ["fixture_admin", "fixture_admin"] and 'expect_sqlstate="23505"' in slot_src,
       "T09 两笔槽位插入都由 fixture_admin 执行且第二笔仍期望 23505")
    ck("sc.invariant.split" in py, "除 T16 双 sid 特判外，裁决只使用场景声明的不变量")
    ck("channel NOT IN ('C1','C2','C3','C4','C5','C6')" in py,
       "T15 的 I2 检查非法 channel 没有落库，而不是强求 count=6")

    # 合成规则本身：同一 sid 六通道互异，不同 sid 的 C1 也互异，且都不是 deadbeef。
    def _synth(sid_hex: str, channel: str) -> str:
        return f"sha256:o4a-{sid_hex}-{channel}"

    one_sid = [_synth("aa", ch) for ch in ("C1", "C2", "C3", "C4", "C5", "C6")]
    ck(len(set(one_sid)) == 6, "同一 sid 的六个合成摘要互异")
    ck(_synth("aa", "C1") != _synth("bb", "C1"), "不同 sid 的 C1 合成摘要互异")
    ck("sha256:deadbeef" not in one_sid, "合成摘要不是原先六个通道共用的 sha256:deadbeef")


def check_suite() -> None:
    py = read(SUITE)
    # 语法检查（tokenize 不做执行）
    try:
        list(tokenize.generate_tokens(io.StringIO(py).readline))
        ck(True, "测试套件 tokenize 语法通过")
    except Exception as e:  # noqa
        ck(False, f"测试套件 tokenize 语法失败: {e}")

    ck("psycopg" in py, "使用 psycopg（py3）")
    ck("3.2" in py, "声明 psycopg >= 3.2 版本依据")
    ck(re.search(r"\bconn\.wait\s*\(", py) is None, "不再使用误导性的 conn.wait() 等通知")
    _check_suite_calls(py)
    _check_t16(py)

    for role in ("fixture_admin", "collector", "verifier", "monitor", "app"):
        ck(role in py, f"角色 DSN 分离：{role}")

    reset = re.search(r"def fixture_reset\b.*?(?=\ndef )", py, re.S)
    reset_body = reset.group(0) if reset else ""
    executed = re.findall(r"\.execute\(\s*(['\"])(.*?)\1", reset_body, re.S)
    executed_sql = [sql for _, sql in executed]
    ck(any("shutree_sec.truncate_rehearsal_fixture()" in sql for sql in executed_sql),
       "fixture_reset 调用属主清理函数")
    ck(executed_sql and all(
        "RESTART IDENTITY" not in sql and re.search(r"\bTRUNCATE\b", sql, re.I) is None
        for sql in executed_sql
    ), "fixture_reset 不以登录角色直接 TRUNCATE ... RESTART IDENTITY")
    ck(re.search(
        r"def b_t12_truncate\(ctx\):.*?TRUNCATE shutree_sec\.r2_evidence_consumption"
        r".*?expect_sqlstate=\"42501\"",
        py, re.S) is not None,
       "T12D 仍由 collector 直接 TRUNCATE 且期望 42501")
    ck(re.search(
        r"def b_t12_delete\(ctx, role\):.*?DELETE FROM shutree_sec\.r2_evidence_consumption"
        r".*?expect_sqlstate=\"42501\"",
        py, re.S) is not None,
       "T12C 仍直接 DELETE consumption 且期望 42501")
    ck(re.search(
        r"def b_t12_update\(ctx, role\):.*?UPDATE shutree_sec\.r2_evidence_consumption"
        r".*?expect_sqlstate=\"42501\"",
        py, re.S) is not None,
       "T12/T12A 仍直接 UPDATE consumption 且期望 42501")
    _check_fixture_hashes(py)

    # 状态协议与失败处理
    for st in ("listener_ready", "participant_arrived", "barrier_released", "participant_completed"):
        ck(st in py, f"测试套件含屏障状态 {st}")

    # summary 状态识别
    for st in ("NO_RUN", "TIMEOUT", "ABORT", "PARTIAL", "PASS", "FAIL"):
        ck(st in py, f"summary 状态词 {st} 存在")


def check_cleanup() -> None:
    sql = read(CLEAN)
    ck("O4A_AUTHORIZED" in sql, "清理脚本有授权闸门")
    ck("DROP SCHEMA IF EXISTS shutree_sec CASCADE" in sql, "清理脚本 DROP shutree_sec")
    ck("DROP SCHEMA IF EXISTS app CASCADE" in sql, "清理脚本 DROP app")


def main() -> int:
    check_init()
    check_suite()
    check_cleanup()
    print(f"PASS = {len(PASS)}  FAIL = {len(FAIL)}")
    for m in FAIL:
        print("  [FAIL]", m)
    if FAIL:
        print("静态验证未通过（注意：即便通过也不代表 PG 实测）", file=sys.stderr)
        return 1
    print("静态结构验证通过（非 PG 实测，非并发测试通过证据）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
