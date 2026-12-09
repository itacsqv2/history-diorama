"""A small HTTP server on 127.0.0.1 for download and API tests. Each test scripts its answers."""

import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Loopback:
    """`routes` maps a path (without query) to a list of answers, served in order; the last repeats.

    An answer is `(status, headers, body)`, or `(status, headers, body, declared_length)` to send a
    `Content-Length` larger than the body and close early (a truncated download). A `declared_length`
    of None sends no `Content-Length` and ends the body by closing the connection.
    """

    def __init__(self, routes: dict):
        self.routes = {k: list(v) for k, v in routes.items()}
        self.requests: list[dict] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                path, _, query = self.path.partition("?")
                outer.requests.append({"path": path, "query": query, "headers": dict(self.headers)})
                answers = outer.routes.get(path)
                if not answers:
                    self.send_error(404)
                    return
                answer = answers.pop(0) if len(answers) > 1 else answers[0]
                status, headers, body = answer[:3]
                length = answer[3] if len(answer) > 3 else len(body)
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                if length is not None:
                    self.send_header("Content-Length", str(length))
                self.end_headers()
                self.wfile.write(body)
                if length != len(body):
                    self.close_connection = True

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()
