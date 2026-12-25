import java.time.Duration;

import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.common.serialization.SimpleStringSchema;
import org.apache.flink.connector.kafka.sink.KafkaRecordSerializationSchema;
import org.apache.flink.connector.kafka.sink.KafkaSink;
import org.apache.flink.connector.kafka.source.KafkaSource;
import org.apache.flink.connector.kafka.source.enumerator.initializer.OffsetsInitializer;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.streaming.api.functions.windowing.ProcessWindowFunction;
import org.apache.flink.streaming.api.windowing.assigners.TumblingEventTimeWindows;
import org.apache.flink.streaming.api.windowing.windows.TimeWindow;
import org.apache.flink.util.Collector;

/**
 * Load per building and minute, for the live chart and the overload alarm.
 *
 * <p>Flink 2.3. Reads `readings` (12 partitions, keyed by building) and writes `minute-load`.
 */
public class LoadPerMinute {

    public static class Reading {
        public long buildingId;
        public long wh;
        public long measuredAt; // epoch ms, from the meter

        public static Reading parse(String line) { // buildingId,wh,measuredAt
            String[] f = line.split(",");
            Reading r = new Reading();
            r.buildingId = Long.parseLong(f[0]);
            r.wh = Long.parseLong(f[1]);
            r.measuredAt = Long.parseLong(f[2]);
            return r;
        }
    }

    /** Emits "buildingId,minute,wh". */
    public static DataStream<String> perMinute(DataStream<String> lines) {
        WatermarkStrategy<Reading> byMeasuredAt =
                WatermarkStrategy.<Reading>forBoundedOutOfOrderness(Duration.ofSeconds(10))
                        .withTimestampAssigner((r, previous) -> r.measuredAt);

        return lines.map(Reading::parse)
                .returns(Reading.class)
                .assignTimestampsAndWatermarks(byMeasuredAt)
                .keyBy(r -> r.buildingId)
                .window(TumblingEventTimeWindows.of(Duration.ofMinutes(1)))
                .allowedLateness(Duration.ofMinutes(30)) // meters that were offline for a moment
                .process(
                        new ProcessWindowFunction<Reading, String, Long, TimeWindow>() {
                            @Override
                            public void process(
                                    Long building, Context window, Iterable<Reading> readings, Collector<String> out) {
                                long wh = 0;
                                for (Reading r : readings) {
                                    wh += r.wh;
                                }
                                out.collect(building + "," + window.window().getStart() + "," + wh);
                            }
                        });
    }

    public static void main(String[] args) throws Exception {
        StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();
        KafkaSource<String> source =
                KafkaSource.<String>builder()
                        .setBootstrapServers(args[0])
                        .setTopics("readings")
                        .setGroupId("load-per-minute")
                        .setStartingOffsets(OffsetsInitializer.committedOffsets())
                        .setValueOnlyDeserializer(new SimpleStringSchema())
                        .build();
        KafkaSink<String> sink =
                KafkaSink.<String>builder()
                        .setBootstrapServers(args[0])
                        .setRecordSerializer(
                                KafkaRecordSerializationSchema.<String>builder()
                                        .setTopic("minute-load")
                                        .setValueSerializationSchema(new SimpleStringSchema())
                                        .build())
                        .build();
        perMinute(env.fromSource(source, WatermarkStrategy.noWatermarks(), "readings")).sinkTo(sink);
        env.execute("load-per-minute");
    }
}
