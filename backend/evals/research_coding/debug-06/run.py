from stages import parse, pool, evaluate
print(f"score={parse.total + pool.total + evaluate.total}")
