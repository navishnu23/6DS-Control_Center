class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, **extra):
        self.status = status
        self.code = code
        self.message = message
        self.extra = extra
        super().__init__(message)

    def body(self):
        return {"code": self.code, "message": self.message, **self.extra}
