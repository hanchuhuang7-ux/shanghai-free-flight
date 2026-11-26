from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Timer
import sys
import webbrowser


class Static(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".wasm": "application/wasm",
        ".gz": "application/gzip",
    }


root = Path(__file__).resolve().parent
with ThreadingHTTPServer(("127.0.0.1", 0), partial(Static, directory=str(root))) as server:
    url = f"http://127.0.0.1:{server.server_port}/"
    print(url, flush=True)
    if "--no-browser" not in sys.argv:
        launch = Timer(.25, webbrowser.open, args=(url,))
        launch.daemon = True
        launch.start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
