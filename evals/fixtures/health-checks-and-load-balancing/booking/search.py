import grpc

from booking.gen import search_pb2, search_pb2_grpc

# One channel for the life of the process, as the gRPC documentation recommends.
_channel = grpc.insecure_channel("search:50051")
_stub = search_pb2_grpc.SearchStub(_channel)


def ping() -> None:
    _stub.Ping(search_pb2.Empty(), timeout=1)


def free_slots(practice_id: str, calendar: dict) -> list[dict]:
    reply = _stub.FreeSlots(search_pb2.SlotsRequest(practice=practice_id, **calendar), timeout=3)
    return [{"start": slot.start, "doctor": slot.doctor} for slot in reply.slots]
