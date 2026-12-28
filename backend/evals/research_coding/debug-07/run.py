from stages import decode, rank, aggregate
print(f"score={decode.total * rank.total * aggregate.total}")
