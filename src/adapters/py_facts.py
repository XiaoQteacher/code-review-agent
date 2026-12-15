# -*- coding: utf-8 -*-
"""
Python 事实采集器。

设计约束（docs/DESIGN.md §1）：Observer 只产出事实，不做任何判断。
输出 JSON，供 TS 侧的 adapter 合并进 ProjectFacts。

偏移量统一用「码点」表示，TS 侧负责转成 UTF-16 索引。
"""

import ast
import hashlib
import json
import os
import sys

SKIP_DIRS = {
    "__pycache__", ".git", ".hg", ".svn", "node_modules", "dist", "build",
    "out", "venv", ".venv", "env", ".tox", ".mypy_cache", ".pytest_cache",
    ".ruff_cache", "site-packages", "eggs", ".eggs", "vendor",
}


def read_text(path):
    # utf-8-sig：剥掉 BOM。偏移量体系以「无 BOM 文本」为准，TS 侧同样剥
    with open(path, "r", encoding="utf-8-sig", errors="replace") as fh:
        return fh.read()


def line_starts(text):
    starts = [0]
    for i, ch in enumerate(text):
        if ch == "\n":
            starts.append(i + 1)
    return starts


def cp_offset(starts, lineno, col):
    if lineno < 1 or lineno > len(starts):
        return 0
    return starts[lineno - 1] + col


def is_test_path(rel):
    base = os.path.basename(rel)
    return (
        base.startswith("test_")
        or base.endswith("_test.py")
        or base == "conftest.py"
        or rel.startswith("tests/")
        or "/tests/" in rel
        or "/testing/" in rel
    )


def module_to_rel(module, level, from_rel, root):
    if level > 0:
        base = os.path.dirname(from_rel)
        for _ in range(level - 1):
            base = os.path.dirname(base)
        parts = [p for p in module.split(".") if p] if module else []
        cand = os.path.join(base, *parts) if parts else base
    else:
        if not module:
            return None
        cand = os.path.join(*module.split("."))
    cand = cand.replace(chr(92), "/")
    for suffix in ("", ".py", "/__init__.py"):
        full = (cand + suffix).replace(chr(92), "/").lstrip("/")
        if os.path.exists(os.path.join(root, full)):
            return full
    return None


COMPLEXITY_NODES = (
    ast.If, ast.For, ast.While, ast.ExceptHandler, ast.IfExp, ast.Assert, ast.comprehension,
)


def complexity_of(node):
    score = 1
    for child in ast.walk(node):
        if isinstance(child, COMPLEXITY_NODES):
            score += 1
        elif isinstance(child, ast.BoolOp):
            score += len(child.values) - 1
        elif isinstance(child, ast.Match):
            score += len(child.cases)
    return score


def body_fingerprint(source, starts, node):
    body = getattr(node, "body", None)
    if not body:
        return ""
    first = body[0]
    start = cp_offset(starts, first.lineno, first.col_offset)
    end = cp_offset(starts, node.end_lineno, node.end_col_offset)
    text = source[start:end]
    return hashlib.sha1("".join(text.split()).encode("utf-8")).hexdigest()[:16]


def body_lines(node):
    body = getattr(node, "body", None)
    if not body:
        return 0
    return node.end_lineno - body[0].lineno + 1


def signature_of(node, kind, name):
    try:
        if kind in ("function", "method"):
            a = node.args
            total = len(a.posonlyargs) + len(a.args) + len(a.kwonlyargs)
            if a.vararg:
                total += 1
            if a.kwarg:
                total += 1
            return "def %s(%d params)" % (name, total)
        if kind == "class":
            return "class %s" % name
        return str(name)
    except Exception:
        return str(name)


def build_parent_map(tree):
    parents = {}
    for parent in ast.walk(tree):
        for child in ast.iter_child_nodes(parent):
            parents[child] = parent
    return parents


def context_for(node, parents):
    direct = parents.get(node)
    if isinstance(direct, ast.Call) and node in direct.args:
        try:
            return ast.unparse(direct.func)
        except Exception:
            return None
    if isinstance(direct, ast.keyword) and direct.arg:
        return direct.arg
    cur = node
    fallback = None
    while cur in parents:
        cur = parents[cur]
        if isinstance(cur, ast.Assign):
            for tgt in cur.targets:
                if isinstance(tgt, ast.Name):
                    return tgt.id
                if isinstance(tgt, ast.Attribute):
                    return tgt.attr
        if isinstance(cur, ast.AnnAssign) and isinstance(cur.target, ast.Name):
            return cur.target.id
        if isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and fallback is None:
            fallback = cur.name
    return fallback


def collect(root):
    py_files = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fn in filenames:
            if not fn.endswith(".py"):
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, root).replace(chr(92), "/")
            if any(part in SKIP_DIRS for part in rel.split("/")):
                continue
            py_files.append((rel, full, read_text(full)))

    files_fact = []
    symbols = []
    modules = []
    external_calls = []
    numeric_literals = []
    any_usages = []
    await_sites = []
    name_defs = set()
    name_usage = {}
    string_usage = {}

    for rel, full, text in py_files:
        starts = line_starts(text)
        try:
            tree = ast.parse(text)
        except SyntaxError:
            files_fact.append({
                "path": rel, "language": "py",
                "hash": hashlib.sha1(text.encode("utf-8")).hexdigest()[:16],
                "lines": text.count("\n") + 1,
                "isTest": is_test_path(rel),
                "dir": rel.rsplit("/", 1)[0] if "/" in rel else "",
                "afterImportsOffset": 0,
            })
            continue
        parents = build_parent_map(tree)

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    target = module_to_rel(alias.name, 0, rel, root)
                    modules.append({
                        "from": rel, "to": target or alias.name,
                        "specifier": alias.name, "file": rel, "line": node.lineno,
                    })
            elif isinstance(node, ast.ImportFrom):
                target = module_to_rel(node.module or "", node.level, rel, root)
                spec = ("." * node.level) + (node.module or "")
                modules.append({
                    "from": rel, "to": target or spec,
                    "specifier": spec, "file": rel, "line": node.lineno,
                })

        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                name_defs.add(node.name)
            elif isinstance(node, ast.ClassDef):
                name_defs.add(node.name)
            elif isinstance(node, ast.Assign):
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name):
                        name_defs.add(tgt.id)
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                name_defs.add(node.target.id)

        for node in ast.walk(tree):
            if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
                name_usage.setdefault(node.id, []).append((rel, node.lineno))
            elif isinstance(node, ast.Attribute):
                name_usage.setdefault(node.attr, []).append((rel, node.lineno))
            elif isinstance(node, ast.Constant) and isinstance(node.value, str):
                # 安全侧（宁漏勿误）：与符号同名的字符串字面量按潜在动态引用计
                # （getattr(mod, "run")、注册表键等场景，ADR-017 的补充）
                string_usage.setdefault(node.value, []).append((rel, node.lineno))

        def push_symbol(node, kind, name):
            exported = not name.split(".")[-1].startswith("_")
            symbols.append({
                "id": "%s#%s#%s" % (rel, name, kind),
                "name": name,
                "kind": kind,
                "file": rel,
                "range": {
                    "start": {"line": node.lineno, "column": node.col_offset},
                    "end": {"line": node.end_lineno, "column": node.end_col_offset},
                },
                "exported": exported,
                "signature": signature_of(node, kind, name),
                "complexity": complexity_of(node) if kind in ("function", "method") else 0,
                "lines": node.end_lineno - node.lineno + 1,
                "params": (
                    len(node.args.posonlyargs) + len(node.args.args) + len(node.args.kwonlyargs)
                    if kind in ("function", "method") else 0
                ),
                "callSites": 0,
                "refsAnalyzed": True,
                "decorated": bool(node.decorator_list),
                "isComponent": False,
                "bodyHash": body_fingerprint(text, starts, node) if kind in ("function", "method") else "",
                "bodyLines": body_lines(node) if kind in ("function", "method") else 0,
            })

        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                push_symbol(node, "function", node.name)
            elif isinstance(node, ast.ClassDef):
                # 只有 docstring/pass 的类是协议标记，不是实现 —— 记为 interface
                impl = [
                    s for s in node.body
                    if not isinstance(s, ast.Expr)
                    and not (isinstance(s, ast.Pass))
                ]
                kind = "class" if impl else "interface"
                push_symbol(node, kind, node.name)
                for sub in node.body:
                    if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        push_symbol(sub, "method", "%s.%s" % (node.name, sub.name))
            elif isinstance(node, ast.Assign):
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name):
                        is_const = tgt.id.upper() == tgt.id and "_" in tgt.id
                        symbols.append({
                            "id": "%s#%s#%s" % (rel, tgt.id, "constant" if is_const else "variable"),
                            "name": tgt.id,
                            "kind": "constant" if is_const else "variable",
                            "file": rel,
                            "range": {
                                "start": {"line": node.lineno, "column": node.col_offset},
                                "end": {"line": node.end_lineno, "column": node.end_col_offset},
                            },
                            "exported": not tgt.id.startswith("_"),
                            "signature": tgt.id,
                            "complexity": 0,
                            "lines": node.end_lineno - node.lineno + 1,
                            "params": 0,
                            "callSites": 0,
                            "refsAnalyzed": True,
                            "isComponent": False,
                        })

        last_import_end = 0
        for node in tree.body:
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                last_import_end = cp_offset(starts, node.end_lineno, node.end_col_offset)
        # 无 import 时锚点退到模块 docstring 之后（绝不能插到 docstring 之前，
        # 那会让 docstring 不再是模块文档字符串）；两者都没有才用 0
        anchor = last_import_end
        if anchor == 0 and tree.body:
            first = tree.body[0]
            if (
                isinstance(first, ast.Expr)
                and isinstance(first.value, ast.Constant)
                and isinstance(first.value.value, str)
            ):
                anchor = cp_offset(starts, first.end_lineno, first.end_col_offset)
        last_import_end = anchor
        files_fact.append({
            "path": rel,
            "language": "py",
            "hash": hashlib.sha1(text.encode("utf-8")).hexdigest()[:16],
            "lines": text.count("\n") + 1,
            "isTest": is_test_path(rel),
            "dir": rel.rsplit("/", 1)[0] if "/" in rel else "",
            "afterImportsOffset": last_import_end,
        })

        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name):
                    fname = node.func.id
                elif isinstance(node.func, ast.Attribute):
                    fname = ast.unparse(node.func)
                else:
                    continue
                root_name = fname.split(".")[0]
                if root_name in name_defs or fname in name_defs:
                    continue
                external_calls.append({"name": fname, "file": rel, "line": node.lineno})
            elif (
                isinstance(node, ast.Constant)
                and isinstance(node.value, (int, float))
                and not isinstance(node.value, bool)
                and not is_test_path(rel)
            ):
                raw = repr(node.value)
                if raw in ("0", "1", "0.0", "1.0"):
                    continue
                enclosing = parents.get(node)
                if isinstance(enclosing, ast.Assign):
                    named = any(isinstance(t, ast.Name) for t in enclosing.targets)
                    if named:
                        continue
                if isinstance(enclosing, ast.AnnAssign) and isinstance(enclosing.target, ast.Name):
                    continue
                # 已经有名字的数值不报：关键字实参、参数默认值
                if isinstance(enclosing, ast.keyword):
                    continue
                if isinstance(enclosing, ast.arguments):
                    continue
                scope_name = "<module>"
                in_condition = False
                walk = node
                while walk in parents:
                    walk = parents[walk]
                    if isinstance(walk, (ast.FunctionDef, ast.AsyncFunctionDef)) and scope_name == "<module>":
                        scope_name = walk.name
                    if isinstance(walk, ast.Compare):
                        in_condition = True
                    if isinstance(walk, (ast.If, ast.While)) and walk.test is not walk and walk in parents:
                        pass
                numeric_literals.append({
                    "file": rel,
                    "value": raw,
                    "start": cp_offset(starts, node.lineno, node.col_offset),
                    "end": cp_offset(starts, node.end_lineno, node.end_col_offset),
                    "line": node.lineno,
                    "contextName": context_for(node, parents),
                    "scope": scope_name,
                    "inCondition": in_condition,
                })
            elif isinstance(node, ast.Name) and node.id == "Any":
                any_usages.append({"file": rel, "line": node.lineno, "contextName": None})
            elif isinstance(node, ast.Await):
                inside_try = False
                for parent in ast.walk(tree):
                    if isinstance(parent, ast.Try):
                        for child in ast.walk(parent):
                            if child is node:
                                inside_try = True
                                break
                await_sites.append({
                    "file": rel,
                    "line": node.lineno,
                    "insideTry": inside_try,
                    "expression": ast.unparse(node.value)[:120],
                    "enclosingSymbol": None,
                })

    for sym in symbols:
        uses = name_usage.get(sym["name"], [])
        self_line = sym["range"]["start"]["line"]
        body = [u for u in uses if not (u[0] == sym["file"] and u[1] == self_line)]
        # 安全侧（宁漏勿误）：同名字符串字面量 = 潜在动态引用；
        # 装饰器注册（@app.route 等）= 已被某处注册使用，不当死导出。
        body.extend(string_usage.get(sym["name"], []))
        if sym.get("decorated"):
            body.append((sym["file"], self_line))
        sym["callSites"] = len(body)

    return {
        "files": files_fact,
        "symbols": symbols,
        "modules": modules,
        "externalCalls": external_calls,
        "numericLiterals": numeric_literals,
        "anyUsages": any_usages,
        "awaitSites": await_sites,
    }


if __name__ == "__main__":
    root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else ".")
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print(json.dumps(collect(root), ensure_ascii=False))