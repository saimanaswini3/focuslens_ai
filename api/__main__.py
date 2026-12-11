import uvicorn


if __name__ == "__main__":
    # App detail requests include the executable name in the query string.
    uvicorn.run("api.main:app", host="127.0.0.1", port=8000, access_log=False)
