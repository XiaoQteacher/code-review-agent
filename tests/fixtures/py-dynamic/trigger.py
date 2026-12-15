import importlib

_module = importlib.import_module("dynmod")
_result = _module.dynamic_import_target()
