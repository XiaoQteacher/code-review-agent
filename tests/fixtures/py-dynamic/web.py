def route(path):
    def deco(fn):
        return fn

    return deco


@route("/hello")
def decorated_handler():
    return "hi"
