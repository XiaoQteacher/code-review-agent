# -*- coding: utf-8 -*-
"""
Python 表面结构（surface）提取：供统一验证通道做 ast-equivalence / api-diff 比对。
从 stdin 读源码，输出 JSON：exports / functions / imports / bodyStatements。
"""
import ast
import json
import sys

src = sys.stdin.read().lstrip("\ufeff")
tree = ast.parse(src)
exports = []
funcs = []
imports = []
stmts = {}

for node in tree.body:
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        name = node.name
        if not name.startswith("_"):
            exports.append("function " + name)
        funcs.append(name)
        stmts[name] = len(node.body)
    elif isinstance(node, ast.ClassDef):
        if not node.name.startswith("_"):
            exports.append("class " + node.name)
        for sub in node.body:
            if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                key = node.name + "." + sub.name
                funcs.append(key)
                stmts[key] = len(sub.body)
    elif isinstance(node, ast.Assign):
        for t in node.targets:
            if isinstance(t, ast.Name) and not t.id.startswith("_"):
                exports.append("const " + t.id)
    elif isinstance(node, ast.Import):
        for a in node.names:
            imports.append(a.name)
    elif isinstance(node, ast.ImportFrom):
        imports.append(("." * node.level) + (node.module or ""))

print(json.dumps({
    "exports": sorted(exports),
    "functions": sorted(funcs),
    "imports": sorted(imports),
    "bodyStatements": stmts
}))
