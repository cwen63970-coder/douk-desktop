from cx_Freeze import Executable, setup

build_exe_options = {
    "packages": [
        "rich",
        "uvicorn",
        "websockets",
        "fastapi",
        "pydantic",
        "PIL",
        "curl_cffi",
        "aiosqlite",
        "aiofiles",
        "openpyxl",
        "lxml",
        "emoji",
        "javascript",
        "pyperclip",
    ],
    "include_files": [
        ("locale", "locale"),
        ("static", "static"),
    ],
    "include_msvcr": True,
}

executables = [
    Executable(
        script="sidecar_entry.py",
        target_name="DouK-Sidecar",
    )
]

setup(
    name="DouK-Sidecar",
    options={"build_exe": build_exe_options},
    executables=executables,
)
